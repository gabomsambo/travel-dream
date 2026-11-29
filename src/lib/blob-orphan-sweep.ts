import 'server-only';

import { del, list } from '@vercel/blob';
import { Redis } from '@upstash/redis';
import { isAllowedBlobUrl } from '@/lib/blob-url';
import { isUserUploadPathname } from '@/lib/blob-ownership';
import { getBlobUrlsReferencedByAnyTenant } from '@/lib/shared-blob';

const PAGE_SIZE = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SCAN_BUDGET_MS = 4 * 60 * 1000;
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
  nowMs?: () => number;
}

let redisClient: Redis | null = null;

function getRedis(): Redis | null {
  if (redisClient) return redisClient;
  try {
    redisClient = Redis.fromEnv();
    return redisClient;
  } catch {
    return null;
  }
}

function defaultDependencies(): BlobOrphanSweepDependencies {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new Error('BLOB_READ_WRITE_TOKEN is not configured');
  return {
    readCursor: async () => {
      const redis = getRedis();
      if (!redis) return null;
      try {
        return await redis.get<string>(CURSOR_KEY);
      } catch {
        return null;
      }
    },
    writeCursor: async (cursor) => {
      const redis = getRedis();
      if (!redis) return;
      try {
        if (cursor) await redis.set(CURSOR_KEY, cursor, { ex: CURSOR_TTL_SECONDS });
        else await redis.del(CURSOR_KEY);
      } catch {
        return;
      }
    },
    listPage: async (options) => list(options),
    getReferencedUrls: getBlobUrlsReferencedByAnyTenant,
    deleteBlobs: async (urls) => {
      if (urls.length > 0) await del(urls, { token });
    },
    isAllowedPublicUrl: isAllowedBlobUrl,
    nowMs: () => Date.now(),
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
 * Inspect the user-prefixed public uploads and remove only objects older than
 * 24 hours that no tenant row names. A run pages through the listing within its
 * time budget; when the budget ends mid-pass the next run resumes from the
 * saved cursor, and a completed pass clears it so the following run starts from
 * the beginning. Age is not the listing order, so restarting each pass at the
 * start means a blob skipped for age is judged again once it is old enough.
 */
export async function sweepUnregisteredUserUploads(
  dependencies: BlobOrphanSweepDependencies = defaultDependencies(),
): Promise<{ scanned: number; eligible: number; deleted: number; referenced: number; hasMore: boolean }> {
  const nowMs = dependencies.nowMs ?? (() => Date.now());
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new Error('BLOB_READ_WRITE_TOKEN is not configured');

  const cutoff = nowMs() - DAY_MS;
  const deadline = nowMs() + SCAN_BUDGET_MS;

  let scanned = 0;
  let eligible = 0;
  let deleted = 0;
  let referenced = 0;
  let hasMore = false;
  let cursor: string | undefined = (await dependencies.readCursor()) ?? undefined;

  do {
    const page = await dependencies.listPage({
      prefix: 'u/',
      limit: PAGE_SIZE,
      token,
      ...(cursor ? { cursor } : {}),
    });
    if (page.hasMore && !page.cursor) throw new Error('Blob list page is missing its cursor');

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

    scanned += page.blobs.length;
    eligible += oldUploads.length;
    deleted += orphanUrls.length;
    referenced += oldUploads.length - orphanUrls.length;
    hasMore = page.hasMore;
    cursor = page.cursor;
  } while (hasMore && nowMs() < deadline);

  await dependencies.writeCursor(hasMore ? cursor ?? null : null);

  return { scanned, eligible, deleted, referenced, hasMore };
}
