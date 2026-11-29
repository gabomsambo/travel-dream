import 'server-only';

import { del, list } from '@vercel/blob';
import { Redis } from '@upstash/redis';
import { isAllowedBlobUrl } from '@/lib/blob-url';
import { isUserUploadPathname } from '@/lib/blob-ownership';
import { getBlobUrlsReferencedByAnyTenant } from '@/lib/shared-blob';

const PAGE_SIZE = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CURSOR_KEY = 'blob-orphan-sweep:v1:public-cursor';
const CURSOR_TTL_SECONDS = 60 * 24 * 60 * 60;

type BlobListEntry = Pick<Awaited<ReturnType<typeof list>>['blobs'][number], 'pathname' | 'url' | 'uploadedAt'>;
type BlobListPage = { blobs: BlobListEntry[]; cursor?: string; hasMore: boolean };

export interface BlobOrphanSweepDependencies {
  readCursor(): Promise<string | null>;
  writeCursor(cursor: string | null): Promise<void>;
  listPage(options: { prefix: string; limit: number; cursor?: string; token: string }): Promise<BlobListPage>;
  getReferencedUrls(urls: string[]): Promise<Set<string>>;
  deleteBlobs(urls: string[]): Promise<void>;
  isAllowedPublicUrl(url: string): boolean;
  now?: Date;
}

function defaultDependencies(): BlobOrphanSweepDependencies {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new Error('BLOB_READ_WRITE_TOKEN is not configured');
  const redis = Redis.fromEnv();
  return {
    readCursor: async () => await redis.get<string>(CURSOR_KEY),
    writeCursor: async (cursor) => {
      if (cursor) await redis.set(CURSOR_KEY, cursor, { ex: CURSOR_TTL_SECONDS });
      else await redis.del(CURSOR_KEY);
    },
    listPage: async (options) => list(options),
    getReferencedUrls: getBlobUrlsReferencedByAnyTenant,
    deleteBlobs: async (urls) => {
      if (urls.length > 0) await del(urls, { token });
    },
    isAllowedPublicUrl: isAllowedBlobUrl,
  };
}

function urlMatchesPathname(urlValue: string, pathname: string): boolean {
  try {
    return new URL(urlValue).pathname.slice(1) === pathname;
  } catch {
    return false;
  }
}

/**
 * Inspect one page of new user-prefixed public uploads and remove only objects
 * older than 24 hours that no tenant row names. Cursor state in Redis advances
 * one page per cron run, keeping the daily sweep bounded as the store grows.
 */
export async function sweepUnregisteredUserUploads(
  dependencies: BlobOrphanSweepDependencies = defaultDependencies(),
): Promise<{ scanned: number; eligible: number; deleted: number; referenced: number; hasMore: boolean }> {
  const now = dependencies.now ?? new Date();
  const cursor = await dependencies.readCursor();
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new Error('BLOB_READ_WRITE_TOKEN is not configured');

  const page = await dependencies.listPage({
    prefix: 'u/',
    limit: PAGE_SIZE,
    token,
    ...(cursor ? { cursor } : {}),
  });
  if (page.hasMore && !page.cursor) throw new Error('Blob list page is missing its cursor');

  const cutoff = now.getTime() - DAY_MS;
  const oldUploads = page.blobs.filter((blob) => {
    const uploadedAt = new Date(blob.uploadedAt).getTime();
    return Number.isFinite(uploadedAt) && uploadedAt < cutoff &&
      isUserUploadPathname(blob.pathname) &&
      urlMatchesPathname(blob.url, blob.pathname) &&
      dependencies.isAllowedPublicUrl(blob.url);
  });
  const referencedUrls = await dependencies.getReferencedUrls(oldUploads.map((blob) => blob.url));
  const orphanUrls = oldUploads
    .map((blob) => blob.url)
    .filter((url) => !referencedUrls.has(url));

  await dependencies.deleteBlobs(orphanUrls);
  await dependencies.writeCursor(page.hasMore ? page.cursor ?? null : null);

  return {
    scanned: page.blobs.length,
    eligible: oldUploads.length,
    deleted: orphanUrls.length,
    referenced: oldUploads.length - orphanUrls.length,
    hasMore: page.hasMore,
  };
}
