/**
 * @jest-environment node
 *
 * Public sign-up, resend and email confirmation against the real handlers and a
 * real SQLite file. The fixture import must stay first (see ../helpers/tenant-fixture).
 */
import {
  apiRequest,
  assertLocalDatabase,
  resetTenantFixture,
  useUniqueUuids,
} from '../helpers/tenant-fixture';

const mockAfterTasks: Promise<unknown>[] = [];
jest.mock('next/server', () => {
  const actual = jest.requireActual('next/server');
  return { ...actual, after: jest.fn((callback: () => Promise<unknown>) => { mockAfterTasks.push(callback()); }) };
});
jest.mock('botid/server', () => ({
  checkBotId: jest.fn().mockResolvedValue({ isBot: false }),
}));
jest.mock('@/lib/auth-timing', () => ({
  waitForResponseFloor: jest.fn().mockResolvedValue(undefined),
}));

import bcrypt from 'bcryptjs';
import type { Account } from 'next-auth';
import { eq } from 'drizzle-orm';
import { checkBotId } from 'botid/server';
import { db } from '@/db';
import { accounts, users, verificationTokens } from '@/db/schema';
import { waitForResponseFloor } from '@/lib/auth-timing';
import { authorizeCredentials } from '@/lib/credentials-auth';
import { releasePendingRegistration, resolveGoogleSignIn } from '@/lib/email-verification';
import { POST as register } from '@/app/api/auth/register/route';
import { POST as resend } from '@/app/api/auth/resend-verification/route';
import { POST as verify } from '@/app/api/auth/verify-email/route';

const JSON_HEADERS = { 'content-type': 'application/json' };

function post(path: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) {
  return apiRequest(`http://localhost:3000${path}`, 'POST', body, headers) as never;
}

const signUp = (email: string, password: string, name = 'Traveler') =>
  register(post('/api/auth/register', { name, email, password }));
const confirm = (email: string, token: string, password: string) =>
  verify(post('/api/auth/verify-email', { email, token, password }));

async function deliveredLinks(): Promise<URL[]> {
  await Promise.all(mockAfterTasks);
  return info.mock.calls
    .map(([line]) => String(line).match(/https?:\/\/\S+/)?.[0])
    .filter((link): link is string => Boolean(link))
    .map((link) => new URL(link));
}

async function latestToken(email: string): Promise<string> {
  const links = (await deliveredLinks())
    .filter((link) => new URLSearchParams(link.hash.slice(1)).get('email') === email);
  const token = new URLSearchParams(links.at(-1)!.hash.slice(1)).get('token');
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  return token!;
}

async function account(email: string) {
  const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return row;
}

function googleAccount(providerAccountId: string): Account {
  return {
    provider: 'google',
    providerAccountId,
    type: 'oidc',
    access_token: 'google-access-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: 'bearer',
    scope: 'openid email profile',
    id_token: 'google-id-token',
  };
}

let info: jest.SpyInstance;

describe('public credential email verification', () => {
  const env = process.env;

  beforeEach(async () => {
    process.env = { ...env, AUTH_URL: 'http://localhost:3000' };
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    mockAfterTasks.length = 0;
    info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    useUniqueUuids();
    assertLocalDatabase();
    await resetTenantFixture();
  });

  afterEach(() => {
    process.env = env;
    jest.restoreAllMocks();
  });

  it('creates a pending account, confirms it with the token and password once, and rejects replay', async () => {
    const password = 'correct horse battery';
    const created = await signUp('  New@Example.com ', password, 'New Traveler');
    expect(created.status).toBe(202);
    expect(await created.json()).toEqual({
      message: 'If an account can be registered with this email, a verification link will be sent shortly.',
    });

    const pending = await account('new@example.com');
    expect(pending).toMatchObject({ email: 'new@example.com', emailVerified: null });
    await expect(authorizeCredentials('NEW@example.com', password)).rejects.toThrow('Invalid email or password');

    const [link] = await deliveredLinks();
    expect(link.pathname).toBe('/verify-email');
    expect(link.search).toBe('');
    const token = await latestToken('new@example.com');

    const verified = await confirm('new@example.com', token, password);
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ success: true });
    expect((await account('new@example.com')).emailVerified).toBeInstanceOf(Date);
    await expect(authorizeCredentials('NEW@example.com', password)).resolves.toMatchObject({
      email: 'new@example.com',
      id: pending.id,
    });
    expect(await db.select().from(verificationTokens).where(eq(verificationTokens.identifier, 'new@example.com'))).toHaveLength(0);

    const replay = await confirm('new@example.com', token, password);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: 'This verification link is invalid or expired.' });
  });

  it('will not confirm with the wrong password, and leaves the link usable', async () => {
    await signUp('typo@example.com', 'the right password');
    const token = await latestToken('typo@example.com');

    const wrong = await confirm('typo@example.com', token, 'not the password');
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toMatch(/password does not match/);
    expect((await account('typo@example.com')).emailVerified).toBeNull();

    expect((await confirm('typo@example.com', token, 'the right password')).status).toBe(200);
  });

  it('stops a squatter: the owner re-registering takes the address back, and the squatter cannot activate it', async () => {
    // An attacker signs up with someone else's address and their own password.
    await signUp('owner@example.com', 'attacker password');
    // The owner, who receives every link, signs up with their own password.
    await signUp('owner@example.com', 'owner password', 'Owner');
    const ownerToken = await latestToken('owner@example.com');

    // A link proves mailbox access, but confirming also needs the latest sign-up's
    // password, so the attacker's password can never be activated with it.
    expect((await confirm('owner@example.com', ownerToken, 'attacker password')).status).toBe(400);
    expect((await confirm('owner@example.com', ownerToken, 'owner password')).status).toBe(200);

    await expect(authorizeCredentials('owner@example.com', 'attacker password')).rejects.toThrow();
    await expect(authorizeCredentials('owner@example.com', 'owner password')).resolves.toMatchObject({ name: 'Owner' });
  });

  it('fails a confirmation whose password was replaced by a later sign-up', async () => {
    await signUp('race@example.com', 'first password');
    const firstToken = await latestToken('race@example.com');
    await signUp('race@example.com', 'second password');

    // The later sign-up rotated the token as well as the password.
    expect((await confirm('race@example.com', firstToken, 'first password')).status).toBe(400);
    expect((await account('race@example.com')).emailVerified).toBeNull();
  });

  it('never changes a verified account on a repeat sign-up, and answers the same way', async () => {
    await signUp('same@example.com', 'a long password');
    expect((await confirm('same@example.com', await latestToken('same@example.com'), 'a long password')).status).toBe(200);
    const before = await account('same@example.com');
    const linksBefore = (await deliveredLinks()).length;

    const first = await signUp('fresh@example.com', 'a long password');
    const duplicate = await signUp('SAME@example.com', 'another password', 'Other Name');

    expect(duplicate.status).toBe(first.status);
    expect(await duplicate.json()).toEqual(await first.json());
    expect(await account('same@example.com')).toEqual(before);
    // Only the new address got a link; the verified one got nothing to verify.
    const newLinks = (await deliveredLinks()).slice(linksBefore);
    expect(newLinks.map((link) => new URLSearchParams(link.hash.slice(1)).get('email'))).toEqual(['fresh@example.com']);
  });

  it('runs every registration outcome through the same response floor and password hash', async () => {
    const hash = jest.spyOn(bcrypt, 'hash');
    await signUp('floor@example.com', 'a long password');
    await signUp('floor@example.com', 'a long password');
    await resend(post('/api/auth/resend-verification', { email: 'missing@example.com' }));

    expect(waitForResponseFloor).toHaveBeenCalledTimes(3);
    expect(hash).toHaveBeenCalledTimes(2);
  });

  it('keeps legacy accounts from before verification logging in, and sign-up never overwrites them', async () => {
    const legacyHash = await bcrypt.hash('legacy password', 10);
    await db.insert(users).values({ email: 'Legacy@Example.com', name: 'Legacy', hashedPassword: legacyHash });

    await expect(authorizeCredentials('legacy@example.com', 'legacy password')).resolves.toMatchObject({ name: 'Legacy' });

    const response = await signUp('legacy@example.com', 'attacker password');
    expect(response.status).toBe(202);
    expect(await account('Legacy@Example.com')).toMatchObject({ hashedPassword: legacyHash, name: 'Legacy' });
    expect(await account('legacy@example.com')).toBeUndefined();
    await expect(authorizeCredentials('legacy@example.com', 'attacker password')).rejects.toThrow();
    await expect(authorizeCredentials('legacy@example.com', 'legacy password')).resolves.toBeTruthy();
  });

  it('lets a legacy account confirm its address on request without losing access', async () => {
    const legacyHash = await bcrypt.hash('legacy password', 10);
    await db.insert(users).values({ email: 'old@example.com', name: 'Old', hashedPassword: legacyHash });

    await resend(post('/api/auth/resend-verification', { email: 'old@example.com' }));
    // An outstanding link does not lock the account out in the meantime.
    await expect(authorizeCredentials('old@example.com', 'legacy password')).resolves.toBeTruthy();
    expect((await confirm('old@example.com', await latestToken('old@example.com'), 'legacy password')).status).toBe(200);
    expect(await account('old@example.com')).toMatchObject({ hashedPassword: legacyHash });
    await expect(authorizeCredentials('old@example.com', 'legacy password')).resolves.toBeTruthy();
  });

  it('links Google to a verified credentials account so both sign-ins share one account', async () => {
    const verifiedHash = await bcrypt.hash('verified password', 10);
    const [verified] = await db.insert(users)
      .values({ email: 'verified@example.com', hashedPassword: verifiedHash, emailVerified: new Date() })
      .returning();

    expect(await resolveGoogleSignIn('Verified@Example.com', googleAccount('google-verified'), true)).toBe(true);

    const linked = await db.select().from(accounts).where(eq(accounts.userId, verified.id));
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      userId: verified.id,
      provider: 'google',
      providerAccountId: 'google-verified',
    });

    const row = await account('verified@example.com');
    expect(row.hashedPassword).toBe(verifiedHash);
    await expect(authorizeCredentials('verified@example.com', 'verified password')).resolves.toMatchObject({
      id: verified.id,
    });

    // A second Google sign-in for the same account adds no duplicate link.
    expect(await resolveGoogleSignIn('verified@example.com', googleAccount('google-verified'), true)).toBe(true);
    expect(await db.select().from(accounts).where(eq(accounts.userId, verified.id))).toHaveLength(1);
  });

  it('refuses Google for a mixed-case legacy credentials account so no duplicate row is created', async () => {
    const legacyHash = await bcrypt.hash('legacy password', 10);
    const [legacy] = await db.insert(users)
      .values({ email: 'Legacy@Example.com', name: 'Legacy', hashedPassword: legacyHash })
      .returning();

    expect(await resolveGoogleSignIn('legacy@example.com', googleAccount('google-owner-1'), true)).toBe(false);

    expect(await account('legacy@example.com')).toBeUndefined();
    expect(await account('Legacy@Example.com')).toMatchObject({
      id: legacy.id,
      emailVerified: null,
      hashedPassword: legacyHash,
    });
    expect(await db.select().from(accounts).where(eq(accounts.userId, legacy.id))).toHaveLength(0);
    await expect(authorizeCredentials('legacy@example.com', 'legacy password')).resolves.toBeTruthy();
  });

  it('keeps an already-linked Google sign-in working for a legacy credentials account', async () => {
    const legacyHash = await bcrypt.hash('legacy password', 10);
    const [legacy] = await db.insert(users)
      .values({ email: 'linked-legacy@example.com', name: 'Linked Legacy', hashedPassword: legacyHash })
      .returning();
    await db.insert(accounts).values({
      userId: legacy.id,
      type: 'oidc',
      provider: 'google',
      providerAccountId: 'google-legacy-link',
    });

    expect(await resolveGoogleSignIn('Linked-Legacy@Example.com', googleAccount('google-legacy-link'), true)).toBe(true);

    const linked = await db.select().from(accounts).where(eq(accounts.userId, legacy.id));
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      userId: legacy.id,
      provider: 'google',
      providerAccountId: 'google-legacy-link',
    });
    expect(await account('linked-legacy@example.com')).toMatchObject({
      id: legacy.id,
      emailVerified: null,
      hashedPassword: legacyHash,
    });
    await expect(authorizeCredentials('linked-legacy@example.com', 'legacy password')).resolves.toMatchObject({
      id: legacy.id,
    });
  });

  it('keeps an already-linked Google sign-in working for a legacy account without a proven email', async () => {
    const legacyHash = await bcrypt.hash('legacy password', 10);
    const [legacy] = await db.insert(users)
      .values({ email: 'linked-unproven@example.com', name: 'Linked Unproven', hashedPassword: legacyHash })
      .returning();
    await db.insert(accounts).values({
      userId: legacy.id,
      type: 'oidc',
      provider: 'google',
      providerAccountId: 'google-legacy-unproven',
    });

    expect(await resolveGoogleSignIn('Linked-Unproven@Example.com', googleAccount('google-legacy-unproven'), false)).toBe(true);

    const linked = await db.select().from(accounts).where(eq(accounts.userId, legacy.id));
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      userId: legacy.id,
      provider: 'google',
      providerAccountId: 'google-legacy-unproven',
    });
    expect(await account('linked-unproven@example.com')).toMatchObject({
      id: legacy.id,
      emailVerified: null,
      hashedPassword: legacyHash,
    });
  });

  it('lets a returning Google-only account through even before its email is verified', async () => {
    const [googleUser] = await db.insert(users)
      .values({ email: 'google-only@example.com', name: 'Google Only' })
      .returning();

    expect(await resolveGoogleSignIn('google-only@example.com', googleAccount('google-only'), true)).toBe(true);

    expect(await account('google-only@example.com')).toMatchObject({
      id: googleUser.id,
      emailVerified: null,
      hashedPassword: null,
    });
  });

  it('refuses a Google sign-in that does not prove the email when an account already exists', async () => {
    const verifiedHash = await bcrypt.hash('verified password', 10);
    const [verified] = await db.insert(users)
      .values({ email: 'unproven@example.com', hashedPassword: verifiedHash, emailVerified: new Date() })
      .returning();

    expect(await resolveGoogleSignIn('unproven@example.com', googleAccount('google-unproven'), false)).toBe(false);

    expect(await db.select().from(accounts).where(eq(accounts.userId, verified.id))).toHaveLength(0);
    expect((await account('unproven@example.com')).hashedPassword).toBe(verifiedHash);
  });

  it('links nothing for an unproven Google profile with no existing account', async () => {
    expect(await resolveGoogleSignIn('brand-new@example.com', googleAccount('google-new'), false)).toBe(true);

    expect(await account('brand-new@example.com')).toBeUndefined();
    const linked = await db.select().from(accounts)
      .where(eq(accounts.providerAccountId, 'google-new'));
    expect(linked).toHaveLength(0);
  });

  it('lets a verified Google sign-in take over a pending sign-up', async () => {
    await signUp('googlepending@example.com', 'a long password');

    expect(await resolveGoogleSignIn('GooglePending@Example.com', googleAccount('google-pending'), true)).toBe(true);

    expect(await account('googlepending@example.com')).toBeUndefined();
    expect(await db.select().from(verificationTokens)
      .where(eq(verificationTokens.identifier, 'googlepending@example.com'))).toHaveLength(0);
  });

  it('resends without revealing whether an account exists, and invalidates the previous link', async () => {
    await signUp('known@example.com', 'a long password');
    const originalToken = await latestToken('known@example.com');

    const missing = await resend(post('/api/auth/resend-verification', { email: 'missing@example.com' }));
    const known = await resend(post('/api/auth/resend-verification', { email: 'known@example.com' }));
    expect(missing.status).toBe(202);
    expect(known.status).toBe(202);
    expect(await missing.json()).toEqual(await known.json());

    const replacementToken = await latestToken('known@example.com');
    expect(replacementToken).not.toBe(originalToken);
    expect((await confirm('known@example.com', originalToken, 'a long password')).status).toBe(400);
    expect((await confirm('known@example.com', replacementToken, 'a long password')).status).toBe(200);
  });

  it('rejects an expired token without marking the email verified', async () => {
    await signUp('expired@example.com', 'a long password');
    const token = await latestToken('expired@example.com');
    await db.update(verificationTokens).set({ expires: new Date(Date.now() - 1) })
      .where(eq(verificationTokens.identifier, 'expired@example.com'));

    expect((await confirm('expired@example.com', token, 'a long password')).status).toBe(400);
    expect((await account('expired@example.com')).emailVerified).toBeNull();
  });

  it('refuses sign-up before touching the database when production mail is not configured', async () => {
    process.env = { ...process.env, NODE_ENV: 'production', AUTH_URL: 'https://tabidreams.com' };

    const response = await signUp('nomail@example.com', 'a long password');
    expect(response.status).toBe(503);
    expect(await account('nomail@example.com')).toBeUndefined();

    const resent = await resend(post('/api/auth/resend-verification', { email: 'nomail@example.com' }));
    expect(resent.status).toBe(503);
  });

  it('reports a database failure instead of claiming the account was created', async () => {
    jest.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('database unavailable'));

    const response = await signUp('down@example.com', 'a long password');
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/could not create your account/);
    expect(waitForResponseFloor).toHaveBeenCalled();
  });

  it('answers before mail delivery finishes, and a delivery failure leaves a resendable account', async () => {
    process.env.RESEND_API_KEY = 'resend-test-key';
    process.env.EMAIL_FROM = 'Tabi Dreams <hello@mail.tabidreams.com>';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));

    const response = await signUp('flaky@example.com', 'a long password');
    expect(response.status).toBe(202);
    await Promise.all(mockAfterTasks);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await account('flaky@example.com')).toMatchObject({ emailVerified: null });

    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    expect((await resend(post('/api/auth/resend-verification', { email: 'flaky@example.com' }))).status).toBe(202);
    await Promise.all(mockAfterTasks);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('accepts JSON bodies only, so the per-email limiter always sees what the route acts on', async () => {
    const body = { name: 'Traveler', email: 'plain@example.com', password: 'a long password' };
    const response = await register(post('/api/auth/register', body, { 'content-type': 'text/plain' }));
    expect(response.status).toBe(415);
    expect(await account('plain@example.com')).toBeUndefined();

    const resent = await resend(post('/api/auth/resend-verification', { email: 'plain@example.com' }, { 'content-type': 'text/plain' }));
    expect(resent.status).toBe(415);
    const verified = await verify(post('/api/auth/verify-email', { email: 'plain@example.com' }, { 'content-type': 'text/plain' }));
    expect(verified.status).toBe(415);
  });

  it('lets a Google sign-in replace a pending sign-up but never a verified or legacy account', async () => {
    await signUp('pending@example.com', 'a long password');
    expect(await releasePendingRegistration('Pending@Example.com')).toBe(true);
    expect(await account('pending@example.com')).toBeUndefined();
    expect(await db.select().from(verificationTokens).where(eq(verificationTokens.identifier, 'pending@example.com'))).toHaveLength(0);

    await signUp('done@example.com', 'a long password');
    await confirm('done@example.com', await latestToken('done@example.com'), 'a long password');
    expect(await releasePendingRegistration('done@example.com')).toBe(false);
    expect(await account('done@example.com')).toBeDefined();

    await db.insert(users).values({ email: 'legacy@example.com', hashedPassword: await bcrypt.hash('x'.repeat(8), 10) });
    expect(await releasePendingRegistration('legacy@example.com')).toBe(false);
    expect(await account('legacy@example.com')).toBeDefined();
  });

  it('rejects BotID-marked sign-up requests before creating an account', async () => {
    (checkBotId as jest.Mock).mockResolvedValueOnce({ isBot: true });
    const response = await signUp('bot@example.com', 'a long password');

    expect(response.status).toBe(403);
    expect(await account('bot@example.com')).toBeUndefined();
  });

  it('proceeds with sign-up when the BotID check itself is unavailable', async () => {
    (checkBotId as jest.Mock).mockRejectedValueOnce(new Error('the x-vercel-oidc-token header is missing'));
    const response = await signUp('resilient@example.com', 'a long password');

    expect(response.status).toBe(202);
    expect(await account('resilient@example.com')).toMatchObject({ emailVerified: null });
  });
});
