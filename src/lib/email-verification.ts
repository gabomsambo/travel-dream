import bcrypt from 'bcryptjs';
import { and, eq, gt, isNotNull, isNull, sql, TransactionRollbackError } from 'drizzle-orm';
import type { Account } from 'next-auth';
import { db } from '@/db';
import { accounts, users, verificationTokens } from '@/db/schema';
import {
  buildVerificationUrl,
  createVerificationToken,
  getAuthBaseUrl,
  hashAuthToken,
  normalizeEmail,
  sendVerificationEmail,
  verificationTokenExpiresAt,
} from '@/lib/auth-email';
import {
  activePasswordHash,
  isPendingAccount,
  toPendingPasswordHash,
} from '@/lib/credential-account-state';

/** A verification link to mail once the response has been sent. */
export interface VerificationMail {
  email: string;
  name: string | null;
  token: string;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const byEmail = (email: string) => sql`lower(${users.email}) = ${email}`;

/** Replace any outstanding token for this email with a fresh one; returns the raw token. */
async function replaceVerificationToken(tx: Tx, email: string): Promise<string> {
  const token = createVerificationToken();
  await tx.delete(verificationTokens).where(eq(verificationTokens.identifier, email));
  await tx.insert(verificationTokens).values({
    identifier: email,
    token: hashAuthToken(token),
    expires: verificationTokenExpiresAt(),
  });
  return token;
}

function isUniqueEmailViolation(error: unknown): boolean {
  // Drizzle wraps the driver error, so walk the cause chain.
  for (let e: unknown = error; e instanceof Error; e = (e as { cause?: unknown }).cause) {
    if (/UNIQUE constraint failed: users\.email/.test(e.message)) return true;
  }
  return false;
}

/**
 * Create a pending credentials account, or replace the password of one that is
 * still pending, together with its verification token in one transaction.
 * Verified, legacy and Google accounts are left untouched. Returns the mail to
 * send, or null when nothing should be sent.
 *
 * Replacing a pending password is what lets the real owner reclaim an address
 * someone else signed up with: confirming requires the password of the latest
 * sign-up, and only the owner receives the link.
 */
export async function registerCredentialsAccount(input: {
  name: string;
  email: string;
  passwordHash: string;
}): Promise<VerificationMail | null> {
  const email = normalizeEmail(input.email);
  const hashedPassword = toPendingPasswordHash(input.passwordHash);
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(users).where(byEmail(email)).limit(1);
      if (!existing) {
        await tx.insert(users).values({ name: input.name, email, hashedPassword, emailVerified: null });
      } else if (isPendingAccount(existing)) {
        await tx.update(users)
          .set({ name: input.name, hashedPassword, updatedAt: new Date().toISOString() })
          .where(and(eq(users.id, existing.id), isNull(users.emailVerified)));
      } else {
        return null;
      }
      return { email, name: input.name, token: await replaceVerificationToken(tx, email) };
    });
  } catch (error) {
    // A concurrent sign-up for the same address won the insert; answer as a duplicate.
    if (isUniqueEmailViolation(error)) return null;
    throw error;
  }
}

/** Issue a fresh link for an unconfirmed credentials account (pending or legacy). */
export async function issueResendVerification(emailInput: string): Promise<VerificationMail | null> {
  const email = normalizeEmail(emailInput);
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(byEmail(email)).limit(1);
    if (!user || user.emailVerified || !user.hashedPassword) return null;
    return { email, name: user.name, token: await replaceVerificationToken(tx, email) };
  });
}

export async function deliverVerificationEmail(mail: VerificationMail, origin: string): Promise<void> {
  const url = buildVerificationUrl(getAuthBaseUrl(origin), mail.email, mail.token);
  await sendVerificationEmail(mail.email, mail.name, url);
}

export type VerificationOutcome = 'verified' | 'invalid-link' | 'wrong-password';

/**
 * Confirm an email with the mailed token and the account's password. Requiring
 * the password binds confirmation to the person who chose it, so a link cannot
 * activate a password someone else set on that address.
 */
export async function verifyCredentialsEmail(
  emailInput: string,
  token: string,
  password: string,
): Promise<VerificationOutcome> {
  const email = normalizeEmail(emailInput);
  const hashedToken = hashAuthToken(token);
  const now = new Date();
  const tokenMatches = and(
    eq(verificationTokens.identifier, email),
    eq(verificationTokens.token, hashedToken),
    gt(verificationTokens.expires, now),
  );

  const [verification] = await db.select().from(verificationTokens).where(tokenMatches).limit(1);
  if (!verification) return 'invalid-link';
  const [user] = await db.select().from(users)
    .where(and(byEmail(email), isNotNull(users.hashedPassword), isNull(users.emailVerified)))
    .limit(1);
  if (!user?.hashedPassword) return 'invalid-link';

  const storedHash = user.hashedPassword;
  if (!(await bcrypt.compare(password, activePasswordHash(storedHash)))) return 'wrong-password';

  try {
    await db.transaction(async (tx) => {
      // Guarded on the hash just checked: a sign-up that replaced the pending
      // password in the meantime makes this confirmation fail instead of
      // activating a password the caller did not prove.
      const updated = await tx.update(users)
        .set({ emailVerified: now, hashedPassword: activePasswordHash(storedHash), updatedAt: now.toISOString() })
        .where(and(eq(users.id, user.id), eq(users.hashedPassword, storedHash), isNull(users.emailVerified)))
        .returning({ id: users.id });
      const consumed = await tx.delete(verificationTokens).where(tokenMatches)
        .returning({ token: verificationTokens.token });
      if (updated.length === 0 || consumed.length === 0) tx.rollback();
      await tx.delete(verificationTokens).where(eq(verificationTokens.identifier, email));
    });
  } catch (error) {
    if (error instanceof TransactionRollbackError) return 'invalid-link';
    throw error;
  }
  return 'verified';
}

/** The user this provider account is already linked to, if any. */
async function linkedUserId(account: Account): Promise<string | undefined> {
  const [linked] = await db.select({ userId: accounts.userId })
    .from(accounts)
    .where(and(
      eq(accounts.provider, account.provider),
      eq(accounts.providerAccountId, account.providerAccountId),
    ))
    .limit(1);
  return linked?.userId;
}

/** Link a Google account to an existing user, unless it is already linked. */
async function linkGoogleAccount(userId: string, account: Account): Promise<void> {
  if (account.type !== 'oauth' && account.type !== 'oidc') return;
  const type = account.type;
  if (await linkedUserId(account)) return;

  await db.insert(accounts).values({
    userId,
    type,
    provider: account.provider,
    providerAccountId: account.providerAccountId,
    refresh_token: account.refresh_token ?? null,
    access_token: account.access_token ?? null,
    expires_at: account.expires_at ?? null,
    token_type: account.token_type ?? null,
    scope: account.scope ?? null,
    id_token: account.id_token ?? null,
    session_state: typeof account.session_state === 'string' ? account.session_state : null,
  });
}

/**
 * Decide what a Google sign-in does with an existing account for the same
 * address, returning whether the sign-in may continue.
 *
 * - No account: let Auth.js create a new one.
 * - Pending sign-up for the address: discard it, since it never logged in.
 * - Verified credentials account: link Google to it so both sign-ins reach the
 *   same account and the password keeps working.
 * - Legacy credentials account from before verification existed: refuse an
 *   unlinked sign-in, so no second row can be created for a differently-cased
 *   address and its password keeps working. An account this Google sign-in is
 *   already linked to keeps working, so an existing link is never revoked.
 * - Google-only account (no password): let the already-linked sign-in continue.
 *
 * A Google profile that does not assert `email_verified` may not take over an
 * existing account, but a sign-in this provider account is already linked to
 * the same user keeps working. Only Google is ever linked.
 */
export async function resolveGoogleSignIn(
  emailInput: string,
  account: Account,
  emailVerified: boolean,
): Promise<boolean> {
  if (account.provider !== 'google' || (account.type !== 'oauth' && account.type !== 'oidc')) {
    return true;
  }
  const email = normalizeEmail(emailInput);
  const [user] = await db.select().from(users).where(byEmail(email)).limit(1);
  if (!user) return true;
  if (!emailVerified) return (await linkedUserId(account)) === user.id;
  if (isPendingAccount(user)) {
    await releasePendingRegistration(email);
    return true;
  }
  if (user.emailVerified) {
    await linkGoogleAccount(user.id, account);
    return true;
  }
  if (user.hashedPassword === null) return true;
  return (await linkedUserId(account)) === user.id;
}

/**
 * Remove a pending sign-up so a Google sign-in for the same address can create
 * its account. Google has proven control of the address, and a pending row can
 * never have logged in, so it owns nothing. Verified and legacy accounts are
 * never removed.
 */
export async function releasePendingRegistration(emailInput: string): Promise<boolean> {
  const email = normalizeEmail(emailInput);
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(byEmail(email)).limit(1);
    if (!user || !isPendingAccount(user)) return false;
    await tx.delete(users).where(and(
      eq(users.id, user.id),
      isNull(users.emailVerified),
      eq(users.hashedPassword, user.hashedPassword!),
    ));
    await tx.delete(verificationTokens).where(eq(verificationTokens.identifier, email));
    return true;
  });
}
