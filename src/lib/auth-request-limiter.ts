import {
  checkRateLimit,
  getClientIdentifier,
  getEmailRateLimitIdentifier,
  type RateLimitResult,
} from '@/lib/rate-limit';

export async function getSubmittedAuthEmail(request: Request): Promise<string | null> {
  if (request.method !== 'POST') return null;
  const contentType = request.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      const form = await request.clone().formData();
      const email = form.get('email');
      return typeof email === 'string' && email.trim() ? email : null;
    }
    if (contentType.includes('application/json')) {
      const body: unknown = await request.clone().json();
      if (body && typeof body === 'object' && 'email' in body && typeof body.email === 'string' && body.email.trim()) {
        return body.email;
      }
    }
  } catch {
    // The endpoint remains responsible for rejecting malformed request bodies.
  }
  return null;
}

/** Enforce separate IP and opaque-email buckets on public auth endpoints. */
export async function checkAuthRequestLimit(request: Request): Promise<RateLimitResult | null> {
  const ipResult = await checkRateLimit(getClientIdentifier(request), 'auth');
  if (!ipResult.success) return ipResult;

  const email = await getSubmittedAuthEmail(request);
  if (!email) return null;
  const emailIdentifier = await getEmailRateLimitIdentifier(email);
  const emailResult = await checkRateLimit(emailIdentifier, 'auth-email');
  return emailResult.success ? null : emailResult;
}
