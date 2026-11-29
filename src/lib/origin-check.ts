import { NextResponse } from 'next/server';
import { isCronSecretPath } from '@/lib/middleware-paths';

/** The only production browser origin allowed to make state-changing API calls. */
export const PRODUCTION_ORIGIN = 'https://tabidreams.com';

type OriginRequest = {
  method: string;
  nextUrl: { pathname: string };
  headers: { get(name: string): string | null };
};

/**
 * Token-authenticated Shortcut posts, the installed-app share target, and
 * CRON_SECRET workers are not browser sessions on tabidreams.com. A present
 * but foreign Origin must not 403 them.
 */
export function isOriginCheckExempt(pathname: string): boolean {
  if (pathname === '/api/share/links' || pathname.startsWith('/api/share/links/')) return true;
  if (pathname === '/share-target' || pathname.startsWith('/share-target/')) return true;
  return isCronSecretPath(pathname);
}

/**
 * Local `next dev` and `next start` both need http://localhost. The production
 * build used for the local check runs with NODE_ENV=production and no
 * VERCEL_ENV; Vercel production sets VERCEL_ENV=production. A browser cannot
 * forge Origin, so allowing localhost outside that environment does not open
 * a cross-site hole on the public site.
 */
export function localOriginsAllowed(): boolean {
  return process.env.VERCEL_ENV !== 'production';
}

export function isAllowedApiOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  // An Origin is scheme + host + port. A path, query, or userinfo is not one.
  if (url.origin.toLowerCase() !== origin.toLowerCase()) return false;
  if (url.origin === PRODUCTION_ORIGIN) return true;
  if (!localOriginsAllowed()) return false;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  // Node reports the IPv6 hostname with brackets (`[::1]`); the URL spec leaves
  // them off (`::1`). Accept both.
  const host = url.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * Reject non-GET `/api/*` calls whose Origin is present and not the public
 * site (localhost outside Vercel production). A missing Origin is allowed:
 * browsers send Origin on cross-site writes, and server-to-server callers
 * often send none. Returns null when the request may proceed.
 */
export function crossOriginApiRejection(request: OriginRequest): NextResponse | null {
  if (request.method.toUpperCase() === 'GET') return null;
  const { pathname } = request.nextUrl;
  if (isOriginCheckExempt(pathname)) return null;
  if (!pathname.startsWith('/api/')) return null;

  const origin = request.headers.get('origin');
  // Fetch's Headers.get returns null when the header is absent. A Map-backed
  // stand-in returns undefined. Either one means the caller sent no Origin.
  if (origin == null) return null;
  if (isAllowedApiOrigin(origin)) return null;

  return NextResponse.json(
    { error: 'cross-origin' },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}
