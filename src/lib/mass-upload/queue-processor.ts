import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { put } from '@vercel/blob';
import type { Source } from '@/types/database';
import type { GeminiExtractionResult, PipelinePlace } from '@/types/extraction-pipeline';
import type { LinkDetails, LinkProviderRecord } from '@/types/link-import';
import {
  cacheSourceProcessingWork,
  claimNextQueuedSource,
  completeSource,
  markSourceEnriching,
  recordSourceFailure,
  recordSourceDeferral,
  recordSourceInterruption,
  reclaimExpiredSourceLeases,
  createPlacesFromPipeline,
} from '@/lib/db-mutations';
import { getQueueDepth, getSourceById } from '@/lib/db-queries';
import { getGeminiExtractionService } from './gemini-extraction-service';
import { reserveSpend, SpendLimitError } from '@/lib/spend-guard';
import { getGooglePlacesEnrichmentService, GooglePlacesUnavailableError } from './google-places-enrichment';
import { QUEUE_CONFIG } from './queue-config';
import { extractionContext } from '@/lib/link-import/extraction-context';
import { withTikTokTaggedPlace } from '@/lib/link-import/tiktok-place';
import { filterSocialLinkEnrichedPlaces, filterSocialLinkExtractedPlaces, filterSocialLinkPlaces } from '@/lib/link-import/place-filter';
import { isLinkDetails, isLinkProviderResult, type LinkDetailsProvider } from '@/lib/link-import/details';
import { tiktokPageProvider } from '@/lib/link-import/providers/tiktok-page';
import { instagramPreviewProvider } from '@/lib/link-import/providers/instagram-preview';
import { isAllowedBlobUrl } from '@/lib/blob-url';
import {
  deleteTikTokBlob,
  getTikTokPrivateBlob,
  isAllowedPrivateBlobUrl,
  isPrivateBlobUrl,
  putTikTokPrivateBlob,
} from '@/lib/tiktok-private-blob';

/**
 * A run was cut short. NOT a verdict about the screenshot: the item is requeued
 * with its attempt budget untouched.
 */
export class ProcessingInterrupted extends Error {
  constructor(message: string, readonly cause_: 'watchdog' | 'upstream' | 'deadline' = 'watchdog') {
    super(message);
    this.name = 'ProcessingInterrupted';
  }
}

/** Work that should be retried after a short wait, without spending interruption budget. */
class ProcessingDeferred extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcessingDeferred';
  }
}

export interface ProcessQueueResult {
  workerId: string;
  claimed: number;
  completed: number;
  failed: number;
  deferred: number;
  interrupted: number;
  stalled: number;
  leaseLost: number;
  placesCreated: number;
  /** Lanes that ended because claiming threw; a persistent one shows up here. */
  claimErrors: number;
  claimError?: string;
  /**
   * Lanes that ended because writing an item's outcome threw. The item keeps its
   * lease and the reclaim picks it up later.
   */
  outcomeErrors: number;
  outcomeError?: string;
  reclaimed: { requeued: number; stalled: number };
  remaining: number;
  stoppedBecause:
    | 'queue-empty'
    | 'deadline'
    | 'max-items'
    | 'contended'
    | 'claim-error'
    | 'outcome-error';
  elapsedMs: number;
}

export interface ProcessQueueOptions {
  /** Epoch ms after which no new item is claimed. Defaults to the run budget. */
  deadlineAt?: number;
  /** Upper bound on items claimed by this run. */
  maxItems?: number;
  /** Identifies the run in lease ids and logs. */
  workerId?: string;
  /** Injectable clock (tests). */
  now?: () => number;
}

/**
 * Drain the mass-upload queue until the clock runs out.
 *
 * Safe to run concurrently and safe to re-run: every item is claimed with an
 * atomic compare-and-set, every write back is guarded by the lease id, and work
 * already paid for (Gemini extraction, thumbnail) is cached on the source so a
 * retry never re-charges an upstream API.
 */
export async function processQueue(options: ProcessQueueOptions = {}): Promise<ProcessQueueResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const workerId = options.workerId ?? `w_${randomUUID()}`;
  const deadlineAt =
    options.deadlineAt ?? startedAt + QUEUE_CONFIG.runBudgetMs - QUEUE_CONFIG.runSafetyMarginMs;
  const maxItems = options.maxItems ?? Number.POSITIVE_INFINITY;

  const result: ProcessQueueResult = {
    workerId,
    claimed: 0,
    completed: 0,
    failed: 0,
    deferred: 0,
    interrupted: 0,
    stalled: 0,
    leaseLost: 0,
    placesCreated: 0,
    claimErrors: 0,
    outcomeErrors: 0,
    reclaimed: { requeued: 0, stalled: 0 },
    remaining: 0,
    stoppedBecause: 'queue-empty',
    elapsedMs: 0,
  };

  // ── Recover work stranded by a killed run ──────────────────────────────
  const reclaimed = await reclaimExpiredSourceLeases(
    new Date(now() - QUEUE_CONFIG.leaseTtlMs).toISOString(),
    QUEUE_CONFIG.maxInterruptions
  );
  const reclaimedFailed = reclaimed.failed ?? 0;
  result.reclaimed = { requeued: reclaimed.requeued, stalled: reclaimed.stalled };
  result.stalled += reclaimed.stalled;
  result.failed += reclaimedFailed;
  if (reclaimed.requeued + reclaimed.stalled + reclaimedFailed > 0) {
    console.log(
      `[MassUpload ${workerId}] reclaimed ${reclaimed.requeued} interrupted source(s), parked ${reclaimed.stalled} as stalled`
    );
  }

  // ── Drain the queue with a fixed number of lanes ───────────────────────
  let stopped: ProcessQueueResult['stoppedBecause'] | null = null;
  // Reserved synchronously so concurrent lanes cannot overshoot maxItems.
  let reserved = 0;
  const lane = async (): Promise<void> => {
    // Every candidate taken by another run is not an empty queue: with several
    // runs and lanes contending for the same candidate window, a lane that
    // exits on the first lost race leaves work sitting in the queue.
    let contentionRetries = 0;
    while (true) {
      if (reserved >= maxItems) {
        stopped ??= 'max-items';
        return;
      }
      const remainingMs = deadlineAt - now();
      if (remainingMs < QUEUE_CONFIG.itemMinBudgetMs) {
        stopped ??= 'deadline';
        return;
      }

      reserved++;
      const leaseId = `${workerId}:${randomUUID()}`;
      // A claim that throws is this lane's problem, not the run's: the other
      // lanes keep their work, and the run still reports and still chains.
      let claim: Awaited<ReturnType<typeof claimNextQueuedSource>>;
      try {
        claim = await claimNextQueuedSource(leaseId);
      } catch (error) {
        reserved--;
        const message = error instanceof Error ? error.message : String(error);
        result.claimErrors++;
        result.claimError = message;
        stopped = 'claim-error';
        console.error(`[MassUpload ${workerId}] claim failed, ending this lane: ${message}`);
        return;
      }
      const source = claim.source;
      if (!source) {
        reserved--;
        if (claim.contended && contentionRetries < QUEUE_CONFIG.claimContentionRetries) {
          contentionRetries++;
          continue;
        }
        stopped ??= claim.contended ? 'contended' : 'queue-empty';
        return;
      }
      contentionRetries = 0;
      result.claimed++;

      // The watchdog keeps the run in charge of its own clock: an item that
      // would outlive the function is interrupted by us, on our terms, instead
      // of the platform killing the process mid-write.
      const itemBudgetMs = Math.min(
        QUEUE_CONFIG.itemMaxBudgetMs,
        Math.max(QUEUE_CONFIG.itemMinBudgetMs, deadlineAt - now())
      );

      // Writing the outcome back can fail too — recordSourceInterruption and
      // recordSourceFailure run inside processOne's own catch. That ends this
      // lane and nothing else: the item keeps its lease, so the reclaim in the
      // next run picks it up, and this run still reports and still chains.
      try {
        await processOne(source, leaseId, itemBudgetMs, result, { now, deadlineAt });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        result.outcomeErrors++;
        result.outcomeError = message;
        stopped = 'outcome-error';
        console.error(
          `[MassUpload ${workerId}] could not record the outcome for ${source.id}, ending this lane: ${message}`
        );
        return;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.max(1, QUEUE_CONFIG.itemConcurrency) }, () => lane())
  );

  result.stoppedBecause = stopped ?? 'queue-empty';
  try {
    result.remaining = await getQueueDepth();
  } catch (error) {
    // The depth read is reporting, not work: losing it must not cost the run its
    // summary. The safety-net cron re-reads the queue a tick later.
    console.warn(`[MassUpload ${workerId}] could not read the remaining queue depth:`, error);
  }
  result.elapsedMs = now() - startedAt;

  console.log(
    `[MassUpload ${workerId}] ${result.completed} completed, ${result.failed} failed, ${result.deferred} deferred, ` +
      `${result.interrupted} interrupted, ${result.stalled} stalled, ${result.placesCreated} places, ` +
      `${result.claimErrors} claim error(s), ${result.outcomeErrors} outcome write error(s), ` +
      `${result.remaining} remaining (${result.stoppedBecause}, ${result.elapsedMs}ms)`
  );

  return result;
}

/** What the run is still waiting on when an item is cut short. */
interface InFlightWork {
  extraction?: { promise: Promise<GeminiExtractionResult>; thumbnailUrl?: string };
}

/** The run's own clock, so an item never salvages work past the run deadline. */
interface RunClock {
  now: () => number;
  deadlineAt: number;
}

/** Process one claimed screenshot, recording exactly one outcome for it. */
async function processOne(
  source: Source,
  leaseId: string,
  budgetMs: number,
  result: ProcessQueueResult,
  clock: RunClock
): Promise<void> {
  const inFlight: InFlightWork = {};
  const watchdog = new AbortController();
  const timer = setTimeout(
    () =>
      watchdog.abort(
        new ProcessingInterrupted(`Item budget of ${budgetMs}ms exceeded`, 'watchdog')
      ),
    budgetMs
  );

  try {
    const placesCreated = await runPipeline(source, leaseId, watchdog.signal, inFlight);
    const completed = await completeSource(source.id, leaseId);
    if (!completed) {
      // Only reachable if a reclaim beat us; lease TTL > item budget makes this
      // effectively impossible. A retry keeps ids already stored on
      // `outcome.created`, so those insertions are not relabeled as links.
      result.leaseLost++;
      console.warn(`[MassUpload] lease lost while completing ${source.id}`);
      return;
    }
    result.completed++;
    result.placesCreated += placesCreated;
  } catch (error) {
    if (
      (error instanceof ProcessingDeferred || error instanceof SpendLimitError) &&
      !watchdog.signal.aborted
    ) {
      const outcome = await recordSourceDeferral(source.id, leaseId, error.message);
      if (outcome === 'lease-lost') result.leaseLost++;
      else result.deferred++;
      console.info(`[MassUpload] ${source.id} deferred: ${error.message}`);
      return;
    }

    const interruption = asInterruption(error, watchdog.signal);
    if (interruption) {
      // Write anything already paid for while the lease is still ours: the
      // interruption below releases it, and a write after that lands nowhere.
      await salvageInFlightExtraction(source.id, leaseId, inFlight, clock);
      const outcome = await recordSourceInterruption(
        source.id,
        leaseId,
        interruption.message,
        QUEUE_CONFIG.maxInterruptions
      );
      if (outcome === 'lease-lost') result.leaseLost++;
      else if (outcome === 'stalled') result.stalled++;
      else if (outcome === 'failed') result.failed++;
      else result.interrupted++;
      console.warn(`[MassUpload] ${source.id} interrupted (${outcome}): ${interruption.message}`);
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    const outcome = await recordSourceFailure(source.id, leaseId, message, QUEUE_CONFIG.maxAttempts);
    if (outcome === 'lease-lost') result.leaseLost++;
    else result.failed++;
    console.error(`[MassUpload] ${source.id} failed (${outcome}): ${message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Returns the interruption this error represents, or null if it is a real failure. */
function asInterruption(error: unknown, signal: AbortSignal): ProcessingInterrupted | null {
  if (error instanceof ProcessingInterrupted) return error;
  if (signal.aborted) {
    const reason = signal.reason;
    return reason instanceof ProcessingInterrupted
      ? reason
      : new ProcessingInterrupted('Run was interrupted before finishing', 'watchdog');
  }
  if (error instanceof GooglePlacesUnavailableError) {
    return new ProcessingInterrupted(error.message, 'upstream');
  }
  // A constraint violation is a genuine defect about this row, not a clock
  // problem, so it stays a failure however transient the rest looks.
  if (isDatabaseConstraintViolation(error)) return null;
  if (isTransientDatabaseError(error)) {
    return new ProcessingInterrupted(`Database unavailable: ${messageOf(error)}`, 'upstream');
  }
  if (isTransientUpstreamError(error)) {
    return new ProcessingInterrupted(`Upstream unavailable: ${messageOf(error)}`, 'upstream');
  }
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The error plus everything it wraps.
 *
 * `withErrorHandling` rethrows a friendlier Error with the driver's own error as
 * `cause`, so classification looks at the whole chain instead of a flattened
 * message and can still see a `LibsqlError`'s `code`.
 */
function errorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current = error;
  for (let depth = 0; current != null && depth < 5; depth++) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

const DATABASE_CONSTRAINT =
  /\b(UNIQUE|FOREIGN KEY|NOT NULL|CHECK|PRIMARY KEY)\s+constraint\s+(failed|violation)|SQLITE_CONSTRAINT/i;

const TRANSIENT_DATABASE_CODE =
  /^(SQLITE_BUSY|SQLITE_LOCKED|SQLITE_IOERR|SQLITE_PROTOCOL|SERVER_ERROR|HRANA_|CLIENT_CLOSED|CONNECTION_|STREAM_|WEBSOCKET_)/;

const TRANSIENT_DATABASE_MESSAGE =
  /SQLITE_BUSY|SQLITE_LOCKED|SQLITE_IOERR|SQLITE_PROTOCOL|database (?:is|table is) locked|stream (?:is )?(?:closed|expired|not found)|Hrana|client is closed|connection (?:is )?(?:closed|reset)|server returned HTTP status 5\d\d/i;

/** Constraint violations are real defects: they must still consume an attempt. */
function isDatabaseConstraintViolation(error: unknown): boolean {
  return errorChain(error).some((link) => DATABASE_CONSTRAINT.test(messageOf(link)));
}

/**
 * A database that was busy, restarting or unreachable while the item's outcome
 * was written back said nothing about the screenshot. Before this, three such
 * blips exhausted the attempt budget and buried work that was never bad.
 */
function isTransientDatabaseError(error: unknown): boolean {
  if (isDatabaseConstraintViolation(error)) return false;
  return errorChain(error).some((link) => {
    const code = (link as { code?: unknown })?.code;
    if (typeof code === 'string' && TRANSIENT_DATABASE_CODE.test(code)) return true;
    return TRANSIENT_DATABASE_MESSAGE.test(messageOf(link));
  });
}

/**
 * Rate limits and upstream outages are not verdicts about the screenshot. They
 * used to burn attempts and bury good images; now they only requeue.
 */
function isTransientUpstreamError(error: unknown): boolean {
  return errorChain(error).some((link) => {
    const status = (link as { status?: number })?.status;
    if (typeof status === 'number' && (status === 429 || status >= 500)) return true;

    // A blob fetch that hits its own AbortSignal.timeout rejects with a
    // TimeoutError the item watchdog knows nothing about — still a clock-out,
    // never a verdict about the image.
    const name = (link as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') return true;

    // Unanchored on purpose: the Gemini SDK and withErrorHandling both wrap the
    // original message ("[GoogleGenerativeAI Error]: ... : fetch failed").
    return /\b(429|500|502|503|504)\b|overloaded|rate.?limit|quota|too many requests|fetch failed|aborted due to timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket hang up|network error/i.test(
      messageOf(link)
    );
  });
}

/** Full extraction → enrichment → persistence pipeline for one Inbox source. */
async function runPipeline(
  source: Source,
  leaseId: string,
  signal: AbortSignal,
  inFlight: InFlightWork
): Promise<number> {
  if (!source.userId) {
    // Genuine data problem, not a clock problem.
    throw new Error('No userId on source');
  }

  let meta = (source.meta ?? {}) as NonNullable<Source['meta']>;
  const cached = meta.massUpload ?? {};
  let extraction = cached.extraction as GeminiExtractionResult | undefined;
  let thumbnailUrl = cached.thumbnailUrl;

  if (source.type === 'url') {
    if (!extraction) {
      signal.throwIfAborted();
      const text = await linkTextForExtraction(source, meta, leaseId, signal);
      const pending = getGeminiExtractionService().extractFromText(text, meta.platform ?? 'social link', source.userId);
      // Keep the same paid-work salvage and lease cache used by screenshot OCR.
      inFlight.extraction = { promise: pending };
      extraction = await withAbort(pending, signal);
      inFlight.extraction = undefined;
    }
    if (extraction) {
      // Sanitize model output before caching it so countries and areas cannot
      // survive retries as if they were successful place results.
      extraction = { ...extraction, places: filterSocialLinkPlaces(extraction.places) };
      await cacheSourceProcessingWork(source.id, leaseId, { extraction });
    }
    // The page read may have just stored the TikTok POI on the source. Refresh
    // this scoped row before applying deterministic tagged-place handling.
    const refreshed = await getSourceById(source.id, source.userId);
    if (refreshed?.meta) meta = refreshed.meta as NonNullable<Source['meta']>;
  } else if (!extraction || !thumbnailUrl) {
    const buffer = await downloadScreenshot(source.uri, signal);

    if (!thumbnailUrl) thumbnailUrl = await generateThumbnail(buffer, source, signal);

    if (!extraction) {
      signal.throwIfAborted();
      const fileName = meta.uploadInfo?.originalName || source.id;
      const pending = getGeminiExtractionService().extractFromImage(
        buffer,
        fileName,
        source.userId,
        meta.tiktokPhotoImport?.context,
      );
      // Published while the call is outstanding: if the watchdog fires now, the
      // caller gets a short grace to keep what Gemini was already paid for.
      inFlight.extraction = { promise: pending, thumbnailUrl };
      extraction = await withAbort(pending, signal);
      inFlight.extraction = undefined;
      // Persist before enrichment so an interruption after this point never
      // pays Gemini for the same screenshot twice.
      await cacheSourceProcessingWork(source.id, leaseId, { extraction, thumbnailUrl });
    } else if (thumbnailUrl) {
      await cacheSourceProcessingWork(source.id, leaseId, { thumbnailUrl });
    }
  }

  // Older cached extractions predate deterministic POI handling. Apply this
  // even to cached results so a retry also preserves the tag.
  extraction = withTikTokTaggedPlace(extraction, meta.link?.platform === 'tiktok' ? meta.link.details : undefined);
  if (source.type === 'url' && extraction) {
    extraction = { ...extraction, places: filterSocialLinkPlaces(extraction.places) };
  }

  if (!(await markSourceEnriching(source.id, leaseId))) {
    throw new ProcessingInterrupted('Lease lost before enrichment', 'watchdog');
  }

  // A carousel slide whose post already linked its places matches its own read
  // against those places; enriching its extraction would mint new ones.
  const knownPhotoPlaceIds = source.type === 'screenshot'
    ? meta.tiktokPhotoImport?.knownPlaceIds ?? []
    : [];

  signal.throwIfAborted();
  let enrichedPlaces: PipelinePlace[];
  if (knownPhotoPlaceIds.length > 0) {
    enrichedPlaces = (extraction?.places ?? []).map((place) => ({
      ...place,
      coords: null,
      address: place.address ?? null,
      googlePlaceId: null,
    }));
  } else {
    const candidates = source.type === 'url'
      ? await getGooglePlacesEnrichmentService().enrichPlaces(
          extraction?.places ?? [],
          source.userId,
          signal,
          { allowNameOnly: true }
        )
      : await getGooglePlacesEnrichmentService().enrichPlaces(
          extraction?.places ?? [],
          source.userId,
          signal
        );
    enrichedPlaces = source.type === 'url'
      ? filterSocialLinkEnrichedPlaces(candidates)
      : candidates;
    // Persist the post-filter list, empty included, so a later caption retry
    // does not mistake a discarded area for a found place.
    if (source.type === 'url' && extraction) {
      const kept = filterSocialLinkExtractedPlaces(extraction.places, candidates);
      if (kept.length !== extraction.places.length) {
        extraction = { ...extraction, places: kept };
        await cacheSourceProcessingWork(source.id, leaseId, { extraction });
      }
    }
  }

  const tagged = meta.link?.details;
  if (tagged?.placeName) {
    const taggedName = tagged.placeName.trim().toLocaleLowerCase();
    const poi = enrichedPlaces.find((place) => place.name.trim().toLocaleLowerCase() === taggedName);
    if (poi) {
      if (tagged.placeAddress && !poi.address) poi.address = tagged.placeAddress;
    }
  }

  if (enrichedPlaces.length === 0 && knownPhotoPlaceIds.length === 0) return 0;

  signal.throwIfAborted();
  const created = await createPlacesFromPipeline(enrichedPlaces, source.id, source.userId);
  return created.createdCount;
}

function pageReaderFor(link: NonNullable<Source['meta']>['link']): {
  name: string;
  label: string;
  getDetails: LinkDetailsProvider['getDetails'];
} | null {
  if (!link?.postId) return null;
  if (link.platform === 'tiktok') {
    if (!link.handle || (link.kind !== 'tiktok-photo' && link.kind !== 'tiktok-video')) return null;
    return { name: 'tiktok-page', label: 'TikTok', getDetails: tiktokPageProvider.getDetails };
  }
  if (link.platform === 'instagram') {
    if (!['instagram-post', 'instagram-reel', 'instagram-video'].includes(link.kind)) return null;
    return { name: 'instagram-preview', label: 'Instagram', getDetails: instagramPreviewProvider.getDetails };
  }
  return null;
}

async function linkTextForExtraction(
  source: Source,
  meta: NonNullable<Source['meta']>,
  leaseId: string,
  signal: AbortSignal,
): Promise<string> {
  const link = meta.link;
  const fallback = source.ocrText ?? '';
  const reader = pageReaderFor(link);
  if (!link || !reader) return fallback;

  const previous = link.providers.find((record) => record.provider === reader.name);
  if (previous?.status === 'ok') return fallback;

  signal.throwIfAborted();
  let output: Awaited<ReturnType<LinkDetailsProvider['getDetails']>>;
  try {
    output = await reader.getDetails(link, { userId: source.userId });
  } catch {
    throw new ProcessingInterrupted(`${reader.label} page read was interrupted`, 'upstream');
  }

  const result = isLinkProviderResult(output) ? output : undefined;
  const details = isLinkDetails(output) ? output : result?.details;
  const reason = result?.reason;
  // Both the busy app-wide slot and a spent daily allowance are waits, not
  // verdicts: excess reads queue until there is room rather than being dropped.
  if (reason === 'throttled' || reason === 'daily_limit') {
    throw new ProcessingDeferred(`${reader.label} page read deferred: ${reason}`);
  }
  // A read the reader could not complete right now (breaker open, a cached
  // negative or exhausted retry, or the guardrails unavailable) is not a
  // verdict about the link and not a clock-out either: the text already saved
  // with the link is enough to extract from, so the item completes through
  // that fallback and spends no interruption budget. Every such outcome is
  // recorded, so the Inbox explains itself with the reason that applies now
  // instead of the one an earlier read left behind.
  if (!details) {
    if (!reason) return fallback;
    const pageRecord: LinkProviderRecord = {
      provider: reader.name,
      status: 'empty',
      reason,
      fetchedAt: new Date().toISOString(),
    };
    const providers = link.providers.some((record) => record.provider === reader.name)
      ? link.providers.map((record) => (record.provider === reader.name ? pageRecord : record))
      : [...link.providers, pageRecord];
    await cacheSourceProcessingWork(source.id, leaseId, {
      deferredLinkRead: {
        ocrText: fallback,
        providers,
        details: link.details ?? {},
        ...(link.details?.title ? { title: link.details.title } : {}),
        ...(link.details?.author ? { author: link.details.author } : {}),
      },
    });
    return fallback;
  }

  const merged: LinkDetails = {
    ...details,
    ...link.details,
    ...(details.caption ? { caption: details.caption } : {}),
  };
  const caption = link.captionText ?? link.details?.caption;
  const text = extractionContext(link, caption, merged);
  const fetchedAt = new Date().toISOString();
  const pageRecord: LinkProviderRecord = {
    provider: reader.name,
    status: 'ok',
    details,
    fetchedAt,
  };
  const providers = link.providers.some((record) => record.provider === reader.name)
    ? link.providers.map((record) => (record.provider === reader.name ? pageRecord : record))
    : [...link.providers, pageRecord];
  await cacheSourceProcessingWork(source.id, leaseId, {
    deferredLinkRead: {
      ocrText: text,
      providers,
      details: merged,
      ...(merged.title ? { title: merged.title } : {}),
      ...(merged.author ? { author: merged.author } : {}),
    },
  });
  return text;
}

/**
 * Keep an extraction the run stopped waiting for.
 *
 * Gemini was already charged for it, so an interrupted item waits a short,
 * hard-capped grace for the answer and persists it under the lease it still
 * holds. The grace is skipped outright when the run has no clock to spare, and
 * an answer that misses it is simply lost — the retry pays again, exactly as
 * before. Either way the item's outcome is the interruption the caller records
 * next; nothing here can turn it into a failure.
 */
async function salvageInFlightExtraction(
  sourceId: string,
  leaseId: string,
  inFlight: InFlightWork,
  clock: RunClock
): Promise<void> {
  const pending = inFlight.extraction;
  if (!pending) return;
  inFlight.extraction = undefined;

  const graceMs = QUEUE_CONFIG.lateExtractionGraceMs;
  if (clock.deadlineAt - clock.now() < graceMs) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), graceMs);
  });

  try {
    const settled = await Promise.race([
      pending.promise.then((extraction) => ({ extraction }), () => null),
      expiry,
    ]);
    if (!settled) return;

    await cacheSourceProcessingWork(sourceId, leaseId, {
      extraction: settled.extraction,
      thumbnailUrl: pending.thumbnailUrl,
    });
  } catch (err) {
    console.warn(`[MassUpload] could not keep the in-flight extraction for ${sourceId}:`, err);
  } finally {
    clearTimeout(timer);
  }
}

async function downloadScreenshot(uri: string, signal: AbortSignal): Promise<Buffer> {
  let res: Response;
  const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(QUEUE_CONFIG.blobFetchTimeoutMs)]);
  if (isPrivateBlobUrl(uri)) {
    // TikTok photo imports are the only private-store sources; the public
    // allow-list never admits their host.
    if (!isAllowedPrivateBlobUrl(uri)) throw new Error('Private screenshot URL is not allowed');
    let blob: Awaited<ReturnType<typeof getTikTokPrivateBlob>>;
    try {
      blob = await getTikTokPrivateBlob(uri, null, fetchSignal);
    } catch (err) {
      if (signal.aborted) throw err;
      if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) throw err;
      throw new ProcessingInterrupted('Private Blob fetch failed', 'upstream');
    }
    if (!blob || blob.statusCode !== 200) throw new Error('Private screenshot was not found');
    res = new Response(blob.stream, {
      status: blob.statusCode,
      headers: {
        'content-length': String(blob.blob.size),
        'content-type': blob.blob.contentType,
      },
    });
  } else {
    res = await fetch(uri, {
      signal: fetchSignal,
    });
  }
  if (!res.ok) {
    // 5xx from blob storage is transient; 404 means the file is genuinely gone.
    if (res.status >= 500 || res.status === 429) {
      throw new ProcessingInterrupted(`Blob fetch failed: ${res.status}`, 'upstream');
    }
    throw new Error(`Screenshot download returned HTTP ${res.status}`);
  }

  const declaredSize = Number(res.headers.get('content-length') ?? 0);
  if (declaredSize > QUEUE_CONFIG.maxImageBytes) {
    throw new Error(`Screenshot too large: ${declaredSize} bytes`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.byteLength > QUEUE_CONFIG.maxImageBytes) {
    throw new Error(`Screenshot too large: ${buffer.byteLength} bytes`);
  }
  return buffer;
}

/** Thumbnails are a nice-to-have: a failure here must not cost the screenshot. */
async function generateThumbnail(
  buffer: Buffer,
  source: Source,
  signal: AbortSignal
): Promise<string | undefined> {
  try {
    signal.throwIfAborted();
    const thumbnailBuffer = await sharp(buffer)
      .resize(400, 400, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 80 })
      .toBuffer();
    const thumbKey = `thumbnails/${source.userId}/${source.id}_thumb.jpg`;
    const privateImport = Boolean(source.meta?.tiktokPhotoImport);
    await reserveSpend('blob-bytes', source.userId, thumbnailBuffer.byteLength);
    const thumbBlob = privateImport
      ? await putTikTokPrivateBlob(thumbKey, thumbnailBuffer, 'image/jpeg', { overwrite: true })
      : await put(thumbKey, thumbnailBuffer, {
          access: 'public',
          contentType: 'image/jpeg',
          allowOverwrite: true,
        });
    // A private import's thumbnail must land in the private store, and a public
    // screenshot's in the public one; a store answering with the other kind of
    // URL is misconfigured, and the upload is removed rather than referenced.
    const allowed = privateImport ? isAllowedPrivateBlobUrl(thumbBlob.url) : isAllowedBlobUrl(thumbBlob.url);
    if (!allowed) {
      await deleteTikTokBlob(thumbBlob.url).catch(() => undefined);
      return undefined;
    }
    return thumbBlob.url;
  } catch (err) {
    if (signal.aborted) throw err;
    console.warn(`[MassUpload] thumbnail generation failed for ${source.id}:`, err);
    return undefined;
  }
}

/**
 * Stop waiting on a promise once the watchdog fires. The underlying call may
 * keep running (the Gemini SDK takes no signal), but the run stays in control
 * of its own clock, which is what keeps the platform from killing it mid-write.
 */
function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
