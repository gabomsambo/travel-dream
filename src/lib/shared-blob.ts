/**
 * Guards blob deletion when any tenant row still references the same URL.
 *
 * Screenshots and place photos often share one Vercel Blob object; deleting
 * the inbox row must not remove bytes still used as a place attachment (and
 * vice versa). User initiated deletion always checks both tenants.
 */

import { del } from '@vercel/blob';
import { isAllowedBlobUrl } from '@/lib/blob-url';
import {
  deleteTikTokPrivateBlob,
  deleteTikTokPrivateBlobs,
  isAllowedPrivateBlobUrl,
  isPrivateBlobUrl,
} from '@/lib/tiktok-private-blob';
import { and, eq, inArray, notInArray, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { attachments, collections, places, sources } from '@/db/schema';

export type BlobReferenceExclusions = {
  /** Sources already removed or about to be removed in the same operation */
  excludeSourceIds?: string[];
  /** Attachment row being deleted */
  excludeAttachmentIds?: string[];
};

export async function isBlobUrlStillReferenced(
  userId: string,
  url: string,
  exclusions: BlobReferenceExclusions = {}
): Promise<boolean> {
  if (!url.startsWith('https://')) {
    return false;
  }

  const { excludeSourceIds = [], excludeAttachmentIds = [] } = exclusions;

  const attachmentPredicates = [
    eq(places.userId, userId),
    or(eq(attachments.uri, url), eq(attachments.thumbnailUri, url)),
  ];
  if (excludeAttachmentIds.length > 0) {
    attachmentPredicates.push(notInArray(attachments.id, excludeAttachmentIds));
  }

  const [attachmentHit] = await db
    .select({ id: attachments.id })
    .from(attachments)
    .innerJoin(places, eq(attachments.placeId, places.id))
    .where(and(...attachmentPredicates))
    .limit(1);

  if (attachmentHit) {
    return true;
  }

  const sourceUriPredicates = [eq(sources.userId, userId), eq(sources.uri, url)];
  if (excludeSourceIds.length > 0) {
    sourceUriPredicates.push(notInArray(sources.id, excludeSourceIds));
  }

  const [sourceUriHit] = await db
    .select({ id: sources.id })
    .from(sources)
    .where(and(...sourceUriPredicates))
    .limit(1);

  if (sourceUriHit) {
    return true;
  }

  const sourceThumbPredicates = [
    eq(sources.userId, userId),
    sql`json_extract(${sources.meta}, '$.uploadInfo.thumbnailPath') = ${url}`,
  ];
  if (excludeSourceIds.length > 0) {
    sourceThumbPredicates.push(notInArray(sources.id, excludeSourceIds));
  }

  const [sourceThumbHit] = await db
    .select({ id: sources.id })
    .from(sources)
    .where(and(...sourceThumbPredicates))
    .limit(1);

  return Boolean(sourceThumbHit);
}

function isBlobStoreUrl(url: string): boolean {
  return isAllowedBlobUrl(url) || isAllowedPrivateBlobUrl(url);
}

/**
 * Best-effort delete of a blob URL when no remaining row in any tenant references it.
 * `userId` is kept for call-site compatibility; the reference check is cross-tenant.
 */
export async function releaseBlobIfUnreferenced(
  userId: string,
  url: string | null | undefined,
  exclusions: BlobReferenceExclusions,
  logPrefix: string
): Promise<void> {
  void userId;
  return releaseBlobIfUnreferencedByAnyTenant(url, exclusions, logPrefix);
}

export async function releaseBlobsIfUnreferenced(
  userId: string,
  urls: string[],
  exclusions: BlobReferenceExclusions,
  logPrefix: string
): Promise<void> {
  void userId;
  return releaseBlobsIfUnreferencedByAnyTenant(urls, exclusions, logPrefix);
}

/**
 * True when any tenant still stores this URL. A caller-supplied blob URL is not
 * owned by the caller — a same-tenant check would delete another user's object.
 */
export async function isBlobUrlReferencedByAnyTenant(
  url: string,
  exclusions: BlobReferenceExclusions = {}
): Promise<boolean> {
  if (!url.startsWith('https://')) return false;
  return (await getBlobUrlsReferencedByAnyTenant([url], exclusions)).has(url);
}

/** Batch reference check used by the orphan sweep to avoid one query set per URL. */
export async function getBlobUrlsReferencedByAnyTenant(
  values: string[],
  exclusions: BlobReferenceExclusions = {},
): Promise<Set<string>> {
  const urls = [...new Set(values.filter((value) => value.startsWith('https://')))];
  const referenced = new Set<string>();
  if (urls.length === 0) return referenced;

  const { excludeSourceIds = [], excludeAttachmentIds = [] } = exclusions;
  // Keep each IN clause well below SQLite's parameter limit.
  for (let start = 0; start < urls.length; start += 200) {
    const chunk = urls.slice(start, start + 200);
    const attachmentPredicates = [
      or(inArray(attachments.uri, chunk), inArray(attachments.thumbnailUri, chunk)),
    ];
    if (excludeAttachmentIds.length > 0) {
      attachmentPredicates.push(notInArray(attachments.id, excludeAttachmentIds));
    }
    const sourcePredicates = [inArray(sources.uri, chunk)];
    if (excludeSourceIds.length > 0) sourcePredicates.push(notInArray(sources.id, excludeSourceIds));
    const sourceThumbnailPredicates = [
      or(
        inArray(sql<string | null>`json_extract(${sources.meta}, '$.massUpload.thumbnailUrl')`, chunk),
        inArray(sql<string | null>`json_extract(${sources.meta}, '$.uploadInfo.thumbnailPath')`, chunk),
      ),
    ];
    if (excludeSourceIds.length > 0) {
      sourceThumbnailPredicates.push(notInArray(sources.id, excludeSourceIds));
    }

    const [attachmentHits, sourceHits, thumbnailHits, coverHits] = await Promise.all([
      db.select({ uri: attachments.uri, thumbnailUri: attachments.thumbnailUri })
        .from(attachments)
        .where(and(...attachmentPredicates)),
      db.select({ uri: sources.uri })
        .from(sources)
        .where(and(...sourcePredicates)),
      db.select({
        massUploadThumbnail: sql<string | null>`json_extract(${sources.meta}, '$.massUpload.thumbnailUrl')`,
        uploadInfoThumbnail: sql<string | null>`json_extract(${sources.meta}, '$.uploadInfo.thumbnailPath')`,
      })
        .from(sources)
        .where(and(...sourceThumbnailPredicates)),
      db.select({ url: collections.coverImageUrl })
        .from(collections)
        .where(inArray(collections.coverImageUrl, chunk)),
    ]);

    for (const row of attachmentHits) {
      if (row.uri && chunk.includes(row.uri)) referenced.add(row.uri);
      if (row.thumbnailUri && chunk.includes(row.thumbnailUri)) referenced.add(row.thumbnailUri);
    }
    for (const row of sourceHits) if (row.uri && chunk.includes(row.uri)) referenced.add(row.uri);
    for (const row of thumbnailHits) {
      if (row.massUploadThumbnail && chunk.includes(row.massUploadThumbnail)) referenced.add(row.massUploadThumbnail);
      if (row.uploadInfoThumbnail && chunk.includes(row.uploadInfoThumbnail)) referenced.add(row.uploadInfoThumbnail);
    }
    for (const row of coverHits) if (row.url && chunk.includes(row.url)) referenced.add(row.url);
  }
  return referenced;
}

/**
 * Best-effort delete of a caller-supplied blob URL when no row in any tenant references it.
 */
export async function releaseBlobIfUnreferencedByAnyTenant(
  url: string | null | undefined,
  exclusions: BlobReferenceExclusions,
  logPrefix: string
): Promise<void> {
  if (!url) return;
  return releaseBlobsIfUnreferencedByAnyTenant([url], exclusions, logPrefix);
}

/** Batch user initiated deletion checks before touching either Blob store. */
export async function releaseBlobsIfUnreferencedByAnyTenant(
  values: string[],
  exclusions: BlobReferenceExclusions,
  logPrefix: string,
): Promise<void> {
  const candidates = [...new Set(values.filter((url) => url.startsWith('https://') && isBlobStoreUrl(url)))];
  if (candidates.length === 0) return;

  const referenced = await getBlobUrlsReferencedByAnyTenant(candidates, exclusions);
  const orphans = candidates.filter((url) => !referenced.has(url));
  const publicUrls = orphans.filter(isAllowedBlobUrl);
  const privateUrls = orphans.filter(isPrivateBlobUrl);

  for (let start = 0; start < publicUrls.length; start += 1000) {
    const batch = publicUrls.slice(start, start + 1000);
    try {
      await del(batch.length === 1 ? batch[0] : batch);
    } catch {
      console.warn(`${logPrefix} Failed to delete public blobs`);
    }
  }

  for (let start = 0; start < privateUrls.length; start += 1000) {
    const batch = privateUrls.slice(start, start + 1000);
    try {
      if (batch.length === 1) await deleteTikTokPrivateBlob(batch[0]);
      else {
        const outcome = await deleteTikTokPrivateBlobs(batch);
        if (outcome.status === 'skipped') console.warn(`${logPrefix} Private Blob cleanup skipped`);
      }
    } catch {
      console.warn(`${logPrefix} Failed to delete private blobs`);
    }
  }
}
