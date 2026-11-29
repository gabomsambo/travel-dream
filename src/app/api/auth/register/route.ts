import { NextRequest, NextResponse } from 'next/server';
import { checkBotId } from 'botid/server';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
// TODO(tenant-db): migrate to `forUser(user.id)` from '@/lib/tenant-db'.
// Registration runs before the user exists, so there is no id to scope to.
// eslint-disable-next-line no-restricted-imports -- registration precedes user creation
import { db } from '@/db';
import { users } from '@/db/schema';
import { normalizeEmail } from '@/lib/auth-email';
import { issueVerificationEmail } from '@/lib/email-verification';

const RegisterSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
});

const GENERIC_RESPONSE = {
  message: 'If an account can be registered with this email, a verification link will be sent shortly.',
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

  const parsed = RegisterSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please enter a valid name, email, and password of at least 8 characters.' },
      { status: 400 },
    );
  }

  const email = normalizeEmail(parsed.data.email);
  try {
    const [existingUser] = await db.select().from(users)
      .where(sql`lower(${users.email}) = ${email}`).limit(1);

    if (existingUser) {
      if (!existingUser.emailVerified && existingUser.hashedPassword) {
        await issueVerificationEmail(email, existingUser.name, new URL(request.url).origin);
      }
      return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
    }

    const hashedPassword = await bcrypt.hash(parsed.data.password, 10);
    const [newUser] = await db.insert(users).values({
      name: parsed.data.name,
      email,
      hashedPassword,
      emailVerified: null,
    }).returning();

    try {
      await issueVerificationEmail(email, newUser.name, new URL(request.url).origin);
    } catch (error) {
      // The response stays generic. A later registration attempt can resend a
      // fresh token without confirming whether this email has an account.
      console.error('[Auth] Verification email could not be delivered:', error);
    }

    return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
  } catch (error) {
    // Do not expose whether an email already belongs to an account.
    console.error('[Auth] Registration request failed:', error);
    return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
  }
}
