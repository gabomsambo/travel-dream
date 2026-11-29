/**
 * An import still marked `importing` after this long was cut off before it
 * could record an outcome (a killed request, a deploy), so it may be started
 * again. The route and the Inbox button share this window on purpose: the
 * button must not stay disabled for an import the route would accept.
 */
export const TIKTOK_PHOTO_IMPORT_STALE_MS = 10 * 60 * 1000;

export function isTikTokPhotoImportStale(requestedAt: string | null | undefined, now: number): boolean {
  const startedAt = requestedAt ? Date.parse(requestedAt) : 0;
  return !Number.isFinite(startedAt) || now - startedAt >= TIKTOK_PHOTO_IMPORT_STALE_MS;
}

const LINK_STILL_PROCESSING = new Set(['queued', 'uploaded', 'extracting', 'enriching']);

/**
 * A saved link the queue has not finished reading yet. Its places are not
 * committed until the read completes, so importing photos then would store an
 * empty place set and each slide would look for its own place again.
 */
export function isLinkStillProcessing(processingStatus: string | null | undefined): boolean {
  return Boolean(processingStatus && LINK_STILL_PROCESSING.has(processingStatus));
}

/**
 * A saved link whose places are not committed yet: still being read, or stalled
 * with a retry the cron will run later. Importing photos before that read
 * completes would store an empty place set, so the import stays gated.
 */
export function isLinkPlaceSetPending(processingStatus: string | null | undefined): boolean {
  return isLinkStillProcessing(processingStatus) || processingStatus === 'stalled';
}
