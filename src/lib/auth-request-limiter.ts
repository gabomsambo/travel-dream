import {
  checkRateLimit,
  getClientIdentifier,
  getEmailRateLimitIdentifier,
  type AuthAction,
  type AuthRateLimitTier,
  type RateLimitResult,
} from '@/lib/rate-limit';
import { isJsonContentType } from '@/lib/auth-request-body';

/**
 * The limiter must read the email from exactly the bodies each handler acts on,
 * or a caller could send a body the handler accepts in a format the limiter
 * cannot read and skip the email bucket. The app's own auth routes accept JSON
 * only (`readJsonBody`); NextAuth's credentials callback parses JSON and
 * form-urlencoded, with the same `includes` test (@auth/core lib/utils/web.js).
 */
function isFormContentType(contentType: string | null): boolean {
  return contentType?.includes('application/x-www-form-urlencoded') ?? false;
}

const AUTH_ACTION_PATHS: ReadonlyArray<[AuthAction, (pathname: string) => boolean]> = [
  ['register', (p) => p === '/api/auth/register'],
  ['resend', (p) => p === '/api/auth/resend-verification'],
  ['verify', (p) => p === '/api/auth/verify-email'],
  ['login', (p) => p === '/api/auth/callback/credentials'],
  ['oauth', (p) => p === '/api/auth/signin' || p.startsWith('/api/auth/signin/')],
];

/** The rate-limited auth action a request performs, or null when it is not one. */
export function getAuthAction(method: string, pathname: string): AuthAction | null {
  if (method !== 'POST') return null;
  return AUTH_ACTION_PATHS.find(([, matches]) => matches(pathname))?.[0] ?? null;
}

const EMAIL_TIERS: Record<AuthAction, AuthRateLimitTier | null> = {
  register: 'auth-register-email',
  resend: 'auth-resend-email',
  verify: 'auth-verify-email',
  login: 'auth-login-email',
  oauth: null,
};

export async function getSubmittedAuthEmail(request: Request, action: AuthAction): Promise<string | null> {
  if (request.method !== 'POST') return null;
  const contentType = request.headers.get('content-type');
  try {
    let email: unknown;
    if (isJsonContentType(contentType)) {
      const body: unknown = await request.clone().json();
      email = body && typeof body === 'object' && 'email' in body ? body.email : null;
    } else if (action === 'login' && isFormContentType(contentType)) {
      // @auth/core hands `authorize` Object.fromEntries(params), so the last
      // duplicate `email` wins. Read the same value or the bucket can be dodged.
      email = Object.fromEntries(new URLSearchParams(await request.clone().text())).email;
    }
    return typeof email === 'string' && email.trim() ? email : null;
  } catch {
    // The endpoint remains responsible for rejecting malformed request bodies.
    return null;
  }
}

/**
 * Enforce the action's own per-IP bucket, then its per-email bucket. Returns the
 * failing result, or null when the request may proceed.
 */
export async function checkAuthRequestLimit(
  request: Request,
  action: AuthAction,
): Promise<RateLimitResult | null> {
  const ipResult = await checkRateLimit(getClientIdentifier(request), `auth-${action}-ip`);
  if (!ipResult.success) return ipResult;

  const emailTier = EMAIL_TIERS[action];
  if (!emailTier) return null;
  const email = await getSubmittedAuthEmail(request, action);
  if (!email) return null;
  const emailResult = await checkRateLimit(await getEmailRateLimitIdentifier(email), emailTier);
  return emailResult.success ? null : emailResult;
}
