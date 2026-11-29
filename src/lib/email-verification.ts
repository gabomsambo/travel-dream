import { and, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { users, verificationTokens } from '@/db/schema';
import {
  createVerificationToken,
  getAuthBaseUrl,
  hashAuthToken,
  normalizeEmail,
  sendVerificationEmail,
  verificationTokenExpiresAt,
} from '@/lib/auth-email';

export async function issueVerificationEmail(
  emailInput: string,
  name: string | null,
  origin: string,
): Promise<void> {
  const email = normalizeEmail(emailInput);
  const token = createVerificationToken();
  await db.delete(verificationTokens).where(eq(verificationTokens.identifier, email));
  await db.insert(verificationTokens).values({
    identifier: email,
    token: hashAuthToken(token),
    expires: verificationTokenExpiresAt(),
  });

  const verifyUrl = new URL('/verify-email', getAuthBaseUrl(origin));
  verifyUrl.searchParams.set('email', email);
  verifyUrl.searchParams.set('token', token);
  await sendVerificationEmail(email, name, verifyUrl.toString());
}

export async function verifyCredentialsEmail(emailInput: string, token: string): Promise<boolean> {
  const email = normalizeEmail(emailInput);
  const hashedToken = hashAuthToken(token);
  const now = new Date();

  return db.transaction(async (tx) => {
    const [verification] = await tx.select().from(verificationTokens).where(and(
      eq(verificationTokens.identifier, email),
      eq(verificationTokens.token, hashedToken),
      gt(verificationTokens.expires, now),
    )).limit(1);

    if (!verification) return false;

    const [user] = await tx.select({ id: users.id }).from(users).where(and(
      sql`lower(${users.email}) = ${email}`,
      isNotNull(users.hashedPassword),
    )).limit(1);
    if (!user) return false;

    await tx.update(users).set({ emailVerified: now, updatedAt: now.toISOString() })
      .where(eq(users.id, user.id));
    await tx.delete(verificationTokens).where(and(
      eq(verificationTokens.identifier, email),
      eq(verificationTokens.token, hashedToken),
    ));
    return true;
  });
}
