import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { readJsonBody } from '@/lib/auth-request-body';
import { isBotRequest } from '@/lib/botid-guard';
import { verifyCredentialsEmail } from '@/lib/email-verification';

const VerificationSchema = z.object({
  email: z.string().max(500).trim().email().max(254),
  token: z.string().max(500).regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().max(500).min(1).max(128),
});

export async function POST(request: NextRequest) {
  if (await isBotRequest()) {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 });
  }

  const read = await readJsonBody(request);
  if (!read.ok) return read.response;

  const parsed = VerificationSchema.safeParse(read.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid verification link.' }, { status: 400 });
  }

  try {
    const outcome = await verifyCredentialsEmail(parsed.data.email, parsed.data.token, parsed.data.password);
    if (outcome === 'wrong-password') {
      return NextResponse.json(
        { error: 'That password does not match this sign-up. If you signed up more than once, use the password from your latest sign-up.' },
        { status: 400 },
      );
    }
    if (outcome === 'invalid-link') {
      return NextResponse.json({ error: 'This verification link is invalid or expired.' }, { status: 400 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Auth] Email verification failed:', error);
    return NextResponse.json({ error: 'Unable to verify this link. Please try again.' }, { status: 500 });
  }
}
