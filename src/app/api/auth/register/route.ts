import { after, NextRequest, NextResponse } from 'next/server';
import { checkBotId } from 'botid/server';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { isVerificationEmailConfigured } from '@/lib/auth-email';
import { readJsonBody } from '@/lib/auth-request-body';
import { waitForResponseFloor } from '@/lib/auth-timing';
import { deliverVerificationEmail, registerCredentialsAccount } from '@/lib/email-verification';

// Registration runs before the user exists, so it cannot use `forUser`; the
// account writes live in src/lib/email-verification.ts.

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

  const read = await readJsonBody(request);
  if (!read.ok) return read.response;

  const parsed = RegisterSchema.safeParse(read.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please enter a valid name, email, and password of at least 8 characters.' },
      { status: 400 },
    );
  }

  // Refuse before touching the database: an account created now could never be confirmed.
  if (!isVerificationEmailConfigured()) {
    console.error('[Auth] Sign-up refused: verification email is not configured');
    return NextResponse.json(
      { error: 'Sign-up is temporarily unavailable. Please try again later.' },
      { status: 503 },
    );
  }

  const startedAt = Date.now();
  try {
    // Hash for every outcome so a duplicate costs the same work as a new account.
    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const mail = await registerCredentialsAccount({
      name: parsed.data.name,
      email: parsed.data.email,
      passwordHash,
    });
    if (mail) {
      const origin = new URL(request.url).origin;
      after(() => deliverVerificationEmail(mail, origin).catch((error: unknown) => {
        // The account exists; the person can request another link from the login page.
        console.error('[Auth] Verification email could not be delivered:', error);
      }));
    }
  } catch (error) {
    console.error('[Auth] Registration request failed:', error);
    await waitForResponseFloor(startedAt);
    return NextResponse.json(
      { error: 'We could not create your account right now. Please try again.' },
      { status: 500 },
    );
  }

  // New, duplicate and pending addresses all get the same answer at the same pace.
  await waitForResponseFloor(startedAt);
  return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
}
