import { isAuthRateLimitedPath, isPublicPath, isStaticAssetPath } from '../middleware-paths';

describe('middleware path classification', () => {
  it('skips known static paths but never treats API paths as static', () => {
    expect(isStaticAssetPath('/_next/static/chunks/app.js')).toBe(true);
    expect(isStaticAssetPath('/favicon.ico')).toBe(true);
    expect(isStaticAssetPath('/photo.webp')).toBe(true);
    expect(isStaticAssetPath('/api/places/abc.def')).toBe(false);
    expect(isStaticAssetPath('/api/export/file.csv')).toBe(false);
  });

  it('marks auth entry points for IP and email rate limiting', () => {
    for (const path of [
      '/api/auth/register',
      '/api/auth/resend-verification',
      '/api/auth/verify-email',
      '/api/auth/callback/credentials',
      '/api/auth/signin/google',
    ]) {
      expect(isAuthRateLimitedPath(path)).toBe(true);
    }
    expect(isAuthRateLimitedPath('/api/auth/callback/google')).toBe(false);
  });

  it('keeps the email confirmation page public', () => {
    expect(isPublicPath('/verify-email')).toBe(true);
    expect(isPublicPath('/verify-email/nested')).toBe(true);
    expect(isPublicPath('/library')).toBe(false);
  });
});
