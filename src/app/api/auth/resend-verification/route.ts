import { after, NextRequest, NextResponse } from 'next/server';
import { checkBotId } from 'botid/server';
import { z } from 'zod';
import { isVerificationEmailConfigured } from '@/lib/auth-email';
import { readJsonBody } from '@/lib/auth-request-body';
import { waitForResponseFloor } from '@/lib/auth-timing';
import { deliverVerificationEmail, issueResendVerification } from '@/lib/email-verification';

// Runs before a user is authenticated and must find an account by email, so it
// cannot use `forUser`; the lookup lives in src/lib/email-verification.ts.

const ResendSchema = z.object({ email: z.string().trim().email().max(254) });
const GENERIC_RESPONSE = {
  message: 'If an account can be verified with this email, a verification link will be sent shortly.',
};

export async function POST(request: NextRequest) {
  const verification = await checkBotId({ advancedOptions: { checkLevel: 'basic' } });
  if (verification.isBot) {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 });
  }

  const read = await readJsonBody(request);
  if (!read.ok) return read.response;

  const parsed = ResendSchema.safeParse(read.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 });
  }

  if (!isVerificationEmailConfigured()) {
    console.error('[Auth] Resend refused: verification email is not configured');
    return NextResponse.json(
      { error: 'Email verification is temporarily unavailable. Please try again later.' },
      { status: 503 },
    );
  }

  const startedAt = Date.now();
  try {
    const mail = await issueResendVerification(parsed.data.email);
    if (mail) {
      const origin = new URL(request.url).origin;
      after(() => deliverVerificationEmail(mail, origin).catch((error: unknown) => {
        console.error('[Auth] Verification email could not be delivered:', error);
      }));
    }
  } catch (error) {
    console.error('[Auth] Verification resend request failed:', error);
    await waitForResponseFloor(startedAt);
    return NextResponse.json({ error: 'Please try again in a moment.' }, { status: 500 });
  }

  // Known and unknown addresses get the same answer at the same pace.
  await waitForResponseFloor(startedAt);
  return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
}
