import { createHash, randomBytes } from 'node:crypto';

const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function createVerificationToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashAuthToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function verificationTokenExpiresAt(now = Date.now()): Date {
  return new Date(now + VERIFICATION_TOKEN_TTL_MS);
}

export function verificationTokenIsValid(expiresAt: Date, now = Date.now()): boolean {
  return expiresAt.getTime() > now;
}

export function getAuthBaseUrl(fallback: string): string {
  const configured = process.env.AUTH_URL?.trim();
  if (process.env.NODE_ENV === 'production' && !configured) {
    throw new Error('AUTH_URL must be configured in production for verification links');
  }
  const candidate = configured || fallback;

  try {
    const url = new URL(candidate);
    const isLocalHttp = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if (url.protocol !== 'https:' && !isLocalHttp) {
      throw new Error('AUTH_URL must use HTTPS outside local development');
    }
    return url.origin;
  } catch {
    throw new Error('A valid AUTH_URL is required to send verification email');
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character);
}

export async function sendVerificationEmail(
  email: string,
  name: string | null,
  verificationUrl: string,
): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();

  if (!apiKey || !from) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Verification email is not configured');
    }
    console.info(`[Auth] Development verification email for ${email}: ${verificationUrl}`);
    return;
  }

  const greeting = name ? `Hi ${escapeHtml(name)},` : 'Hello,';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: 'Verify your Tabi Dreams email',
      text: `${greeting}\n\nVerify your email address to finish creating your Tabi Dreams account: ${verificationUrl}\n\nThis link expires in 24 hours. If you did not request this, you can ignore this email.`,
      html: `<p>${greeting}</p><p>Verify your email address to finish creating your Tabi Dreams account:</p><p><a href="${escapeHtml(verificationUrl)}">Verify email</a></p><p>This link expires in 24 hours. If you did not request this, you can ignore this email.</p>`,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Verification email delivery failed (${response.status})`);
  }
}
