import { checkBotId } from 'botid/server';
import { sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
// TODO(tenant-db): runs before a user is authenticated and must find an account by email.
// eslint-disable-next-line no-restricted-imports -- public email verification flow
import { db } from '@/db';
import { users } from '@/db/schema';
import { normalizeEmail } from '@/lib/auth-email';
import { issueVerificationEmail } from '@/lib/email-verification';

const ResendSchema = z.object({ email: z.string().email().max(254) });
const GENERIC_RESPONSE = {
  message: 'If an account can be verified with this email, a verification link will be sent shortly.',
};

export async function POST(request: NextRequest) {
  const verification = await checkBotId({ advancedOptions: { checkLevel: 'basic' } });
  if (verification.isBot) {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }

  const parsed = ResendSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 });
  }

  try {
    const email = normalizeEmail(parsed.data.email);
    const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
    if (user && !user.emailVerified && user.hashedPassword) {
      await issueVerificationEmail(email, user.name, new URL(request.url).origin);
    }
  } catch (error) {
    // Do not reveal whether an account exists or whether delivery succeeded.
    console.error('[Auth] Verification resend request failed:', error);
  }

  return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
}
