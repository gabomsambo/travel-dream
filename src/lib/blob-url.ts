/**
 * Host allowlist for user-supplied blob URLs.
 *
 * Several routes accept a `blobUrl` from the client, then fetch it server-side
 * (and store it as `sources.uri`, which the privileged cron fetches again).
 * Without a host allowlist that is a server-side request forgery primitive, so
 * every such URL must be pinned to the Vercel Blob store before it is fetched
 * or persisted. Mirrors the allowlist pattern used for external photo sources
 * in `src/app/api/places/[id]/attachments/from-source/route.ts`.
 *
 * Public store only. Private Blob hosts are deliberately not accepted here:
 * the only private blobs this app reads are TikTok photo imports, and the two
 * routes that serve them check `isAllowedPrivateBlobUrl()` from
 * `src/lib/tiktok-private-blob.ts` instead, so no existing public-upload route
 * can be handed a private-store URL.
 */

const VERCEL_BLOB_PUBLIC_HOST_SUFFIX = '.public.blob.vercel-storage.com';
const VERCEL_BLOB_PRIVATE_HOST_SUFFIX = '.private.blob.vercel-storage.com';

/**
 * Exact store hostnames accepted, read from the comma-separated
 * `BLOB_ALLOWED_HOSTS` (e.g. `my-store.public.blob.vercel-storage.com`).
 * Production admits only those exact hosts; non-production also accepts any
 * host under the Vercel Blob suffix. Read per call so tests and previews can
 * vary it.
 */
function configuredBlobHosts(): Set<string> {
  return new Set(
    (process.env.BLOB_ALLOWED_HOSTS || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Check a Vercel Blob hostname against the exact host pins. Suffix matching is
 * kept for local development, where developers commonly use their own stores,
 * but production fails closed unless the exact hostname is configured.
 */
export function isAllowedBlobStoreHost(hostname: string, access: 'public' | 'private'): boolean {
  const host = hostname.toLowerCase();
  const suffix = access === 'public'
    ? VERCEL_BLOB_PUBLIC_HOST_SUFFIX
    : VERCEL_BLOB_PRIVATE_HOST_SUFFIX;
  if (!host.endsWith(suffix)) return false;
  if (configuredBlobHosts().has(host)) return true;
  return process.env.NODE_ENV !== 'production';
}

export function isAllowedBlobUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) return false;

  return isAllowedBlobStoreHost(parsed.hostname, 'public');
}

export const BLOB_URL_REJECTED_MESSAGE =
  'blobUrl host not allowed — must be a Vercel Blob URL';
