const STATIC_FILE_EXTENSION = /\.(?:png|jpe?g|gif|svg|webp|webmanifest|txt|xml)$/i;

export function isStaticAssetPath(pathname: string): boolean {
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  return pathname.startsWith('/_next') || pathname === '/favicon.ico' || STATIC_FILE_EXTENSION.test(pathname);
}

/**
 * BotID's challenge script and proxy, rewritten to api.vercel.com by
 * `withBotId` in next.config.js. Middleware runs before those rewrites, so
 * without this a signed-out visitor on /signup would be redirected to /login
 * instead of loading the challenge, and every sign-up would look like a bot.
 * The prefix is fixed by the botid package (dist/next/config).
 */
export const BOTID_PROXY_PREFIX = '/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3/';

export function isBotIdProxyPath(pathname: string): boolean {
  return pathname.startsWith(BOTID_PROXY_PREFIX);
}

/**
 * System routes that authenticate with CRON_SECRET instead of a session.
 * Middleware lets them through before the login redirect; the Origin check
 * uses the same predicate so a cron or worker POST is not rejected for
 * carrying no browser Origin (or a platform one).
 */
export function isCronSecretPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/mass-upload/cron') ||
    pathname.startsWith('/api/mass-upload/process') ||
    pathname === '/api/cron/blob-orphan-sweep' ||
    pathname === '/api/tiktok/diagnostic' ||
    pathname === '/api/instagram/diagnostic'
  );
}

export function isPublicPath(pathname: string): boolean {
  const publicPaths = ['/', '/login', '/signup', '/verify-email', '/api/auth'];
  return publicPaths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
