import { checkBotId } from 'botid/server';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCredentialsEmail } from '@/lib/email-verification';

const VerificationSchema = z.object({
  email: z.string().trim().email().max(254),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export async function POST(request: NextRequest) {
  const botCheck = await checkBotId({ advancedOptions: { checkLevel: 'basic' } });
  if (botCheck.isBot) {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid verification link.' }, { status: 400 });
  }

  const parsed = VerificationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid verification link.' }, { status: 400 });
  }

  try {
    const verified = await verifyCredentialsEmail(parsed.data.email, parsed.data.token);
    if (!verified) {
      return NextResponse.json({ error: 'This verification link is invalid or expired.' }, { status: 400 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Auth] Email verification failed:', error);
    return NextResponse.json({ error: 'Unable to verify this link. Please try again.' }, { status: 500 });
  }
}
