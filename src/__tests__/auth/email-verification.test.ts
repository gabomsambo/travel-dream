/** @jest-environment node */
import {
  apiRequest,
  assertLocalDatabase,
  resetTenantFixture,
} from '../helpers/tenant-fixture';

jest.mock('botid/server', () => ({
  checkBotId: jest.fn().mockResolvedValue({ isBot: false }),
}));

import { and, eq } from 'drizzle-orm';
import { checkBotId } from 'botid/server';
import { db } from '@/db';
import { users, verificationTokens } from '@/db/schema';
import { authorizeCredentials } from '@/lib/credentials-auth';
import { POST as register } from '@/app/api/auth/register/route';
import { POST as resend } from '@/app/api/auth/resend-verification/route';
import { POST as verify } from '@/app/api/auth/verify-email/route';

function post(url: string, body: unknown) {
  return apiRequest(url, 'POST', body) as never;
}

describe('public credential email verification', () => {
  let info: jest.SpyInstance;

  beforeEach(async () => {
    process.env.AUTH_URL = 'http://localhost:3000';
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    assertLocalDatabase();
    await resetTenantFixture();
  });

  afterEach(() => {
    info.mockRestore();
  });

  it('creates an unverified account, verifies it once, and rejects token replay', async () => {
    const payload = { name: 'New Traveler', email: '  New@Example.com ', password: 'correct horse battery' };
    const created = await register(post('http://localhost:3000/api/auth/register', payload));
    expect(created.status).toBe(202);
    const createdBody = await created.json();
    expect(createdBody).toEqual({
      message: 'If an account can be registered with this email, a verification link will be sent shortly.',
    });

    const [account] = await db.select().from(users).where(eq(users.email, 'new@example.com')).limit(1);
    expect(account).toMatchObject({ email: 'new@example.com', emailVerified: null });
    expect(account.hashedPassword).toBeTruthy();
    await expect(authorizeCredentials('NEW@example.com', payload.password)).rejects.toThrow('Invalid email or password');

    const link = String(info.mock.calls[0][0]).match(/https?:\/\/\S+/)?.[0];
    expect(link).toBeTruthy();
    const verificationUrl = new URL(link!);
    const token = verificationUrl.searchParams.get('token')!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const verificationPayload = { email: 'new@example.com', token };
    const verified = await verify(post('http://localhost:3000/api/auth/verify-email', verificationPayload));
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ success: true });
    const [verifiedAccount] = await db.select().from(users).where(eq(users.email, 'new@example.com')).limit(1);
    expect(verifiedAccount.emailVerified).toBeInstanceOf(Date);
    await expect(authorizeCredentials('NEW@example.com', payload.password)).resolves.toMatchObject({
      email: 'new@example.com',
      id: account.id,
    });
    expect(await db.select().from(verificationTokens).where(eq(verificationTokens.identifier, 'new@example.com'))).toHaveLength(0);

    const replay = await verify(post('http://localhost:3000/api/auth/verify-email', verificationPayload));
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: 'This verification link is invalid or expired.' });
  });

  it('returns the same registration response for duplicate and new emails', async () => {
    const first = await register(post('http://localhost:3000/api/auth/register', {
      name: 'Traveler', email: 'same@example.com', password: 'a long password',
    }));
    const duplicate = await register(post('http://localhost:3000/api/auth/register', {
      name: 'Other Name', email: 'same@example.com', password: 'another password',
    }));

    expect(duplicate.status).toBe(first.status);
    expect(await duplicate.json()).toEqual(await first.json());
    const tokens = await db.select().from(verificationTokens).where(eq(verificationTokens.identifier, 'same@example.com'));
    expect(tokens).toHaveLength(1);
  });

  it('resends the message without revealing whether an account exists', async () => {
    const newAccount = await register(post('http://localhost:3000/api/auth/register', {
      name: 'Traveler', email: 'known@example.com', password: 'a long password',
    }));
    const missing = await resend(post('http://localhost:3000/api/auth/resend-verification', {
      email: 'missing@example.com',
    }));
    const known = await resend(post('http://localhost:3000/api/auth/resend-verification', {
      email: 'known@example.com',
    }));

    expect(missing.status).toBe(202);
    expect(known.status).toBe(202);
    expect(await missing.json()).toEqual(await known.json());
    expect(newAccount.status).toBe(202);
    const tokens = await db.select().from(verificationTokens).where(and(
      eq(verificationTokens.identifier, 'known@example.com'),
    ));
    expect(tokens).toHaveLength(1);
  });

  it('rejects an expired token without marking the email verified', async () => {
    await register(post('http://localhost:3000/api/auth/register', {
      name: 'Traveler', email: 'expired@example.com', password: 'a long password',
    }));
    const link = String(info.mock.calls[0][0]).match(/https?:\/\/\S+/)?.[0];
    const verificationUrl = new URL(link!);
    const token = verificationUrl.searchParams.get('token')!;
    await db.update(verificationTokens).set({ expires: new Date(Date.now() - 1) })
      .where(eq(verificationTokens.identifier, 'expired@example.com'));

    const response = await verify(post('http://localhost:3000/api/auth/verify-email', {
      email: 'expired@example.com', token,
    }));
    expect(response.status).toBe(400);
    const [account] = await db.select().from(users).where(eq(users.email, 'expired@example.com')).limit(1);
    expect(account.emailVerified).toBeNull();
  });

  it('invalidates the previous link when a new verification message is requested', async () => {
    await register(post('http://localhost:3000/api/auth/register', {
      name: 'Traveler', email: 'rotate@example.com', password: 'a long password',
    }));
    const originalUrl = new URL(String(info.mock.calls[0][0]).match(/https?:\/\/\S+/)![0]);
    const originalToken = originalUrl.searchParams.get('token')!;

    await resend(post('http://localhost:3000/api/auth/resend-verification', { email: 'rotate@example.com' }));
    const replacementUrl = new URL(String(info.mock.calls[1][0]).match(/https?:\/\/\S+/)![0]);
    const replacementToken = replacementUrl.searchParams.get('token')!;

    const rejected = await verify(post('http://localhost:3000/api/auth/verify-email', {
      email: 'rotate@example.com', token: originalToken,
    }));
    expect(rejected.status).toBe(400);

    const accepted = await verify(post('http://localhost:3000/api/auth/verify-email', {
      email: 'rotate@example.com', token: replacementToken,
    }));
    expect(accepted.status).toBe(200);
  });

  it('rejects BotID-marked sign-up requests before creating an account', async () => {
    (checkBotId as jest.Mock).mockResolvedValueOnce({ isBot: true });
    const response = await register(post('http://localhost:3000/api/auth/register', {
      name: 'Bot', email: 'bot@example.com', password: 'a long password',
    }));

    expect(response.status).toBe(403);
    expect(await db.select().from(users).where(eq(users.email, 'bot@example.com'))).toHaveLength(0);
  });
});
