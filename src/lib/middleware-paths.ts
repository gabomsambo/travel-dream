const STATIC_FILE_EXTENSION = /\.(?:png|jpe?g|gif|svg|webp)$/i;

export function isStaticAssetPath(pathname: string): boolean {
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  return pathname.startsWith('/_next') || pathname === '/favicon.ico' || STATIC_FILE_EXTENSION.test(pathname);
}

export function isAuthRateLimitedPath(pathname: string): boolean {
  return pathname === '/api/auth/register' ||
    pathname === '/api/auth/resend-verification' ||
    pathname === '/api/auth/verify-email' ||
    pathname === '/api/auth/callback/credentials' ||
    pathname === '/api/auth/signin' ||
    pathname.startsWith('/api/auth/signin/');
}

export function isPublicPath(pathname: string): boolean {
  const publicPaths = ['/', '/login', '/signup', '/verify-email', '/api/auth'];
  return publicPaths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
