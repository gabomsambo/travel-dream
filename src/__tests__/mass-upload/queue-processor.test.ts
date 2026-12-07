/**
 * @jest-environment node
 *
 * The rule this file exists to protect: a screenshot that uploaded successfully
 * may never be marked `failed` because a run ran out of clock, was killed, or
 * raced another run. Interruptions requeue; only genuine verdicts about the
 * image consume an attempt.
 */

jest.mock('@/lib/db-mutations', () => ({
  claimNextQueuedSource: jest.fn(),
  markSourceEnriching: jest.fn(),
  cacheSourceProcessingWork: jest.fn(),
  completeSource: jest.fn(),
  recordSourceFailure: jest.fn(),
  recordSourceDeferral: jest.fn(),
  recordSourceInterruption: jest.fn(),
  reclaimExpiredSourceLeases: jest.fn(),
  createPlacesFromPipeline: jest.fn(),
}));
jest.mock('@/lib/db-queries', () => ({
  getQueueDepth: jest.fn(),
  getSourceById: jest.fn(),
}));
jest.mock('@/lib/spend-guard', () => ({
  reserveSpend: jest.fn().mockResolvedValue(undefined),
  SpendLimitError: class SpendLimitError extends Error {
    constructor(
      readonly code: 'limit' | 'unavailable',
      provider: string,
    ) {
      super(
        code === 'limit'
          ? `Daily spend limit reached for ${provider}`
          : 'Spend protection is temporarily unavailable',
      );
      this.name = 'SpendLimitError';
    }
  },
}));
jest.mock('@/lib/mass-upload/gemini-extraction-service', () => ({
  getGeminiExtractionService: () => ({
    extractFromImage: mockExtractFromImage,
    extractFromText: mockExtractFromText,
  }),
}));
jest.mock('@/lib/mass-upload/google-places-enrichment', () => {
  class GooglePlacesUnavailableError extends Error {}
  return {
    GooglePlacesUnavailableError,
    getGooglePlacesEnrichmentService: () => ({ enrichPlaces: mockEnrichPlaces }),
  };
});
jest.mock('sharp', () => jest.fn(() => ({
  resize: () => ({ jpeg: () => ({ toBuffer: async () => Buffer.from('thumb') }) }),
})));
jest.mock('@vercel/blob', () => ({
  put: jest.fn(async () => ({ url: 'https://store.public.blob.vercel-storage.com/thumb.jpg' })),
}));
jest.mock('@/lib/link-import/providers/tiktok-page', () => ({
  tiktokPageProvider: { getDetails: jest.fn() },
}));
jest.mock('@/lib/link-import/providers/instagram-preview', () => ({
  instagramPreviewProvider: { getDetails: jest.fn() },
}));
jest.mock('@/lib/tiktok-private-blob', () => ({
  ...jest.requireActual('@/lib/tiktok-private-blob'),
  getTikTokPrivateBlob: jest.fn(),
  putTikTokPrivateBlob: jest.fn(),
  deleteTikTokPrivateBlob: jest.fn(),
}));

const mockExtractFromImage = jest.fn();
const mockExtractFromText = jest.fn();
const mockEnrichPlaces = jest.fn();

import { processQueue } from '@/lib/mass-upload/queue-processor';
import { tiktokPageProvider } from '@/lib/link-import/providers/tiktok-page';
import { instagramPreviewProvider } from '@/lib/link-import/providers/instagram-preview';
import { QUEUE_CONFIG } from '@/lib/mass-upload/queue-config';
import { GooglePlacesUnavailableError } from '@/lib/mass-upload/google-places-enrichment';
import { getTikTokPrivateBlob, putTikTokPrivateBlob } from '@/lib/tiktok-private-blob';
import {
  claimNextQueuedSource,
  markSourceEnriching,
  cacheSourceProcessingWork,
  completeSource,
  recordSourceFailure,
  recordSourceDeferral,
  recordSourceInterruption,
  reclaimExpiredSourceLeases,
  createPlacesFromPipeline,
} from '@/lib/db-mutations';
import { getQueueDepth, getSourceById } from '@/lib/db-queries';
import { reserveSpend, SpendLimitError } from '@/lib/spend-guard';
import { createMockSource, createMockExtractionResult, createMockPipelinePlace } from '../helpers/mass-upload-helpers';

const mockGetPrivateBlob = getTikTokPrivateBlob as jest.Mock;
const mockPutPrivateBlob = putTikTokPrivateBlob as jest.Mock;

/**
 * The private download path builds a real `Response` around the blob stream;
 * the `Response` in this repo's test setup cannot read one, so the private
 * tests swap in one that can.
 */
class StreamResponse {
  status: number;
  ok: boolean;
  headers: { get: (name: string) => string | null };
  body: ReadableStream<Uint8Array>;

  constructor(
    body: ReadableStream<Uint8Array>,
    init: { status: number; headers: Record<string, string> },
  ) {
    this.status = init.status;
    this.ok = init.status >= 200 && init.status < 300;
    this.headers = { get: (name) => init.headers[name.toLowerCase()] ?? null };
    this.body = body;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const reader = this.body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes.buffer;
  }
}

const mockClaim = claimNextQueuedSource as jest.Mock;
const mockEnriching = markSourceEnriching as jest.Mock;
const mockCache = cacheSourceProcessingWork as jest.Mock;
const mockComplete = completeSource as jest.Mock;
const mockFailure = recordSourceFailure as jest.Mock;
const mockDeferral = recordSourceDeferral as jest.Mock;
const mockInterruption = recordSourceInterruption as jest.Mock;
const mockReclaim = reclaimExpiredSourceLeases as jest.Mock;
const mockCreatePlaces = createPlacesFromPipeline as jest.Mock;
const mockQueueDepth = getQueueDepth as jest.Mock;
const mockGetSourceById = getSourceById as jest.Mock;

/** Hand out the given sources, then report an empty queue. */
function queueOf(...sources: unknown[]) {
  let i = 0;
  mockClaim.mockImplementation(async () =>
    i < sources.length ? { source: sources[i++], contended: false } : { source: null, contended: false }
  );
}

function okImageResponse() {
  return {
    ok: true,
    status: 200,
    headers: { get: () => '8' },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8));
        controller.close();
      },
    }),
  };
}

describe('processQueue', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReclaim.mockResolvedValue({ requeued: 0, stalled: 0, ids: [] });
    mockQueueDepth.mockResolvedValue(0);
    mockGetSourceById.mockResolvedValue(null);
    mockEnriching.mockResolvedValue(true);
    mockCache.mockResolvedValue(true);
    mockComplete.mockResolvedValue(true);
    mockFailure.mockResolvedValue('queued');
    mockDeferral.mockResolvedValue('queued');
    mockInterruption.mockResolvedValue('queued');
    mockCreatePlaces.mockResolvedValue(Object.assign([{ id: 'plc_1' }], { createdCount: 1 }));
    mockExtractFromImage.mockResolvedValue(createMockExtractionResult());
    mockExtractFromText.mockResolvedValue(createMockExtractionResult());
    mockEnrichPlaces.mockResolvedValue([createMockPipelinePlace()]);
    // Every lane consumes its own stream; reusing one Response locks the body
    // after the first screenshot and makes another lane fail spuriously.
    global.fetch = jest.fn().mockImplementation(async () => okImageResponse()) as unknown as typeof fetch;
  });

  // ── The core distinction ─────────────────────────────────────────────

  it('records an interruption, NOT a failure, when the item watchdog fires', async () => {
    queueOf(createMockSource());
    // Extraction never resolves — the watchdog is what ends the item.
    mockExtractFromImage.mockImplementation(() => new Promise(() => {}));

    const result = await processQueue({
      workerId: 'w_test',
      deadlineAt: Date.now() + QUEUE_CONFIG.itemMinBudgetMs + 1_000,
    });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
    expect(result.failed).toBe(0);
  }, 60_000);

  it('records an interruption when Gemini is overloaded (429/503), not a failure', async () => {
    queueOf(createMockSource());
    const overloaded = Object.assign(new Error('[503] The model is overloaded.'), { status: 503 });
    mockExtractFromImage.mockRejectedValue(overloaded);

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
  });

  it('records an interruption when Google Places is unavailable', async () => {
    queueOf(createMockSource());
    mockEnrichPlaces.mockRejectedValue(new GooglePlacesUnavailableError('Google Places unavailable: HTTP 500'));

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
  });

  it('defers a spend-guard refusal instead of a bad extraction, without touching the interruption budget', async () => {
    queueOf(createMockSource({ processingInterruptions: 2 }));
    mockExtractFromImage.mockRejectedValue(new SpendLimitError('limit', 'gemini-vision'));

    const result = await processQueue({ workerId: 'w_spend_limited' });

    expect(result.deferred).toBe(1);
    expect(result.interrupted).toBe(0);
    expect(mockDeferral).toHaveBeenCalledTimes(1);
    expect(mockDeferral).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.stringContaining('gemini-vision'),
    );
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(mockFailure).not.toHaveBeenCalled();
  });

  it('defers a Places enrichment spend refusal without touching the interruption budget', async () => {
    queueOf(createMockSource({ processingInterruptions: 2 }));
    mockEnrichPlaces.mockRejectedValue(new SpendLimitError('limit', 'places-details'));

    const result = await processQueue({ workerId: 'w_spend_limited_places' });

    expect(result.deferred).toBe(1);
    expect(result.interrupted).toBe(0);
    expect(mockDeferral).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.stringContaining('places-details'),
    );
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(mockFailure).not.toHaveBeenCalled();
  });

  it('records a genuine failure when the screenshot itself cannot be processed', async () => {
    queueOf(createMockSource());
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 404, headers: { get: () => null } });

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockFailure).toHaveBeenCalledTimes(1);
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
  });

  it('processes URL sources from saved text without fetching or thumbnailing their social URL', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Social link and caption: Visit Manteigaria in Lisbon',
      meta: { platform: 'tiktok', link: { kind: 'tiktok-video' } },
    });
    queueOf(source);

    const result = await processQueue({ workerId: 'w_link_test' });

    expect(result.completed).toBe(1);
    expect(mockExtractFromText).toHaveBeenCalledWith(
      'Social link and caption: Visit Manteigaria in Lisbon',
      'tiktok',
      expect.any(String),
    );
    expect(mockExtractFromImage).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockCache).toHaveBeenCalledWith(source.id, expect.any(String), {
      extraction: expect.any(Object),
    });
    expect(mockEnrichPlaces).toHaveBeenCalledWith(expect.any(Array), expect.any(String), expect.any(AbortSignal), {
      allowNameOnly: true,
    });
  });

  it('does not save a social-link area name that Google reports as a locality', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Social link and caption: weekend in Alfama',
      meta: { platform: 'tiktok', link: { kind: 'tiktok-video' } },
    });
    queueOf(source);
    mockExtractFromText.mockResolvedValue({
      ...createMockExtractionResult(),
      places: [{
        ...createMockExtractionResult().places[0],
        name: 'Alfama',
        kind: 'landmark',
        city: null,
        country: null,
        admin: null,
      }],
    });
    mockEnrichPlaces.mockImplementation(async (places: Array<Record<string, unknown>>) =>
      places.map((place) => ({
        ...place,
        coords: null,
        address: null,
        googlePlaceId: 'ChIJ_alfama',
        googleTypes: ['locality', 'political'],
      })),
    );

    const result = await processQueue({ workerId: 'w_area_name' });

    expect(result.completed).toBe(1);
    expect(mockCreatePlaces).not.toHaveBeenCalled();
    expect(mockCache).toHaveBeenLastCalledWith(source.id, expect.any(String), {
      extraction: expect.objectContaining({ places: [] }),
    });
  });

  it('defers throttled TikTok links without consuming interruption budget', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Caption supplied by the user',
      processingInterruptions: 2,
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          providers: [],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({ empty: true, reason: 'throttled' });

    const result = await processQueue({ workerId: 'w_tiktok_cap' });

    expect(tiktokPageProvider.getDetails).toHaveBeenCalledWith(
      expect.objectContaining({ postId: '7694185850497666335', platform: 'tiktok' }),
      { userId: source.userId },
    );
    expect(mockDeferral).toHaveBeenCalledTimes(1);
    expect(mockDeferral).toHaveBeenCalledWith(
      source.id,
      expect.any(String),
      expect.stringContaining('throttled'),
    );
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(mockFailure).not.toHaveBeenCalled();
    expect(mockExtractFromText).not.toHaveBeenCalled();
    expect(result.deferred).toBe(1);
    expect(result.interrupted).toBe(0);
    expect(source.processingInterruptions).toBe(2);
  });

  it('keeps deferring TikTok links while the daily reading allowance is spent', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Caption supplied by the user',
      processingInterruptions: 2,
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          providers: [],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({ empty: true, reason: 'daily_limit' });

    const result = await processQueue({ workerId: 'w_tiktok_daily' });

    expect(tiktokPageProvider.getDetails).toHaveBeenCalledWith(
      expect.objectContaining({ postId: '7694185850497666335', platform: 'tiktok' }),
      { userId: source.userId },
    );
    expect(mockDeferral).toHaveBeenCalledTimes(1);
    expect(mockDeferral).toHaveBeenCalledWith(
      source.id,
      expect.any(String),
      expect.stringContaining('daily_limit'),
    );
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(mockFailure).not.toHaveBeenCalled();
    expect(mockExtractFromText).not.toHaveBeenCalled();
    expect(result.deferred).toBe(1);
    expect(result.interrupted).toBe(0);
    expect(source.processingInterruptions).toBe(2);
  });

  it('defers a throttled Instagram preview read without consuming interruption budget', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.instagram.com/p/CQdSTP1CJ5z/',
      ocrText: 'Social link: https://www.instagram.com/p/CQdSTP1CJ5z/',
      processingInterruptions: 1,
      meta: {
        platform: 'instagram',
        link: {
          platform: 'instagram',
          kind: 'instagram-post',
          postId: 'CQdSTP1CJ5z',
          canonicalUrl: 'https://www.instagram.com/p/CQdSTP1CJ5z/',
          providers: [{
            provider: 'instagram-preview',
            status: 'empty',
            reason: 'throttled',
            fetchedAt: '2026-03-01T00:00:00.000Z',
          }],
        },
      },
    });
    queueOf(source);
    (instagramPreviewProvider.getDetails as jest.Mock).mockResolvedValue({ empty: true, reason: 'throttled' });

    const result = await processQueue({ workerId: 'w_instagram_throttled' });

    expect(instagramPreviewProvider.getDetails).toHaveBeenCalledWith(
      expect.objectContaining({ postId: 'CQdSTP1CJ5z', platform: 'instagram' }),
      { userId: source.userId },
    );
    expect(mockDeferral).toHaveBeenCalledTimes(1);
    expect(mockDeferral).toHaveBeenCalledWith(
      source.id,
      expect.any(String),
      expect.stringContaining('throttled'),
    );
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(mockFailure).not.toHaveBeenCalled();
    expect(mockExtractFromText).not.toHaveBeenCalled();
    expect(result.deferred).toBe(1);
    expect(source.processingInterruptions).toBe(1);
  });

  it('persists a successful deferred Instagram preview read before extraction', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.instagram.com/reel/DLHx_WNoXoY/',
      ocrText: 'Social link: https://www.instagram.com/reel/DLHx_WNoXoY/',
      meta: {
        platform: 'instagram',
        link: {
          platform: 'instagram',
          kind: 'instagram-reel',
          postId: 'DLHx_WNoXoY',
          canonicalUrl: 'https://www.instagram.com/reel/DLHx_WNoXoY/',
          providers: [{
            provider: 'instagram-preview',
            status: 'empty',
            reason: 'throttled',
            fetchedAt: '2026-03-01T00:00:00.000Z',
          }],
        },
      },
    });
    queueOf(source);
    (instagramPreviewProvider.getDetails as jest.Mock).mockResolvedValue({
      details: {
        caption: 'Sunset at the beach in Menorca',
        author: 'Island Notes',
        title: 'Menorca coast',
      },
    });

    const result = await processQueue({ workerId: 'w_instagram_ok' });

    expect(mockExtractFromText).toHaveBeenCalledWith(
      expect.stringContaining('Sunset at the beach in Menorca'),
      'instagram',
      expect.any(String),
    );
    expect(mockCache).toHaveBeenCalledWith(
      source.id,
      expect.any(String),
      expect.objectContaining({
        deferredLinkRead: expect.objectContaining({
          ocrText: expect.stringContaining('Sunset at the beach in Menorca'),
          providers: [expect.objectContaining({ provider: 'instagram-preview', status: 'ok' })],
          details: expect.objectContaining({ caption: 'Sunset at the beach in Menorca' }),
          title: 'Menorca coast',
          author: 'Island Notes',
        }),
      }),
    );
    expect(result.completed).toBe(1);
  });

  it('completes blocked TikTok reads through the saved-link fallback and records guidance', async () => {
    const fallback = 'Social link: https://www.tiktok.com/@creator/video/7694185850497666335';
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: fallback,
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
          providers: [{
            provider: 'tiktok-page',
            status: 'empty',
            reason: 'disabled',
            fetchedAt: '2026-03-01T00:00:00.000Z',
          }],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({ empty: true, reason: 'blocked' });

    const result = await processQueue({ workerId: 'w_tiktok_blocked' });

    expect(mockExtractFromText).toHaveBeenCalledWith(fallback, 'tiktok', expect.any(String));
    expect(mockCache).toHaveBeenCalledWith(
      source.id,
      expect.any(String),
      expect.objectContaining({
        deferredLinkRead: expect.objectContaining({
          ocrText: fallback,
          providers: [expect.objectContaining({
            provider: 'tiktok-page',
            status: 'empty',
            reason: 'blocked',
          })],
        }),
      }),
    );
    expect(mockComplete).toHaveBeenCalledTimes(1);
    expect(mockDeferral).not.toHaveBeenCalled();
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(result.completed).toBe(1);
    expect(result.failed).toBe(0);
  });

  // 'transient' is also what a cached negative answers with; 'safety_unavailable'
  // is the guardrails (Upstash) being unreachable.
  it.each(['transient', 'safety_unavailable'] as const)(
    'completes %s TikTok reads through the saved-link fallback without spending an interruption',
    async (reason) => {
    const fallback = 'Social link: https://www.tiktok.com/@creator/video/7694185850497666335';
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: fallback,
      processingInterruptions: 2,
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
          providers: [{
            provider: 'tiktok-page',
            status: 'empty',
            reason: 'disabled',
            fetchedAt: '2026-03-01T00:00:00.000Z',
          }],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({ empty: true, reason });

    const result = await processQueue({ workerId: `w_tiktok_${reason}` });

    expect(mockExtractFromText).toHaveBeenCalledWith(fallback, 'tiktok', expect.any(String));
    expect(mockCache).toHaveBeenCalledWith(
      source.id,
      expect.any(String),
      expect.objectContaining({
        deferredLinkRead: expect.objectContaining({
          ocrText: fallback,
          providers: [expect.objectContaining({
            provider: 'tiktok-page',
            status: 'empty',
            reason,
          })],
        }),
      }),
    );
    expect(mockComplete).toHaveBeenCalledTimes(1);
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(mockDeferral).not.toHaveBeenCalled();
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.completed).toBe(1);
    expect(result.interrupted).toBe(0);
    expect(result.deferred).toBe(0);
    expect(result.failed).toBe(0);
    expect(source.processingInterruptions).toBe(2);
  });

  // A cached negative is the reader's own verdict about the post, so the
  // reason has to reach the provider record: the Inbox otherwise keeps
  // explaining a post that is gone with the reason of an earlier read.
  it.each(['gone', 'unavailable', 'format_changed'] as const)(
    'records the %s read reason so the Inbox can explain itself',
    async (reason) => {
      const fallback = 'Social link: https://www.tiktok.com/@creator/video/7694185850497666335';
      const source = createMockSource({
        type: 'url',
        uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
        ocrText: fallback,
        processingInterruptions: 2,
        meta: {
          platform: 'tiktok',
          link: {
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            handle: 'creator',
            canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
            providers: [{
              provider: 'tiktok-page',
              status: 'empty',
              reason: 'throttled',
              fetchedAt: '2026-03-01T00:00:00.000Z',
            }],
          },
        },
      });
      queueOf(source);
      (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({ empty: true, reason });

      const result = await processQueue({ workerId: `w_tiktok_${reason}` });

      expect(mockExtractFromText).toHaveBeenCalledWith(fallback, 'tiktok', expect.any(String));
      expect(mockCache).toHaveBeenCalledWith(
        source.id,
        expect.any(String),
        expect.objectContaining({
          deferredLinkRead: expect.objectContaining({
            ocrText: fallback,
            providers: [expect.objectContaining({
              provider: 'tiktok-page',
              status: 'empty',
              reason,
            })],
          }),
        }),
      );
      expect(result.completed).toBe(1);
      expect(mockInterruption).not.toHaveBeenCalled();
      expect(mockDeferral).not.toHaveBeenCalled();
      expect(mockFailure).not.toHaveBeenCalled();
      expect(source.processingInterruptions).toBe(2);
    },
  );

  it('retries a deferred TikTok page read after a save-time disabled result', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Social link: https://www.tiktok.com/@creator/video/7694185850497666335',
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
          providers: [{
            provider: 'tiktok-page',
            status: 'empty',
            reason: 'disabled',
            fetchedAt: '2026-03-01T00:00:00.000Z',
          }],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({
      details: {
        caption: 'Visit Manteigaria in Lisbon',
        placeName: 'Manteigaria',
        author: 'Creator',
        contentKind: 'video',
      },
    });

    const result = await processQueue({ workerId: 'w_tiktok_disabled_retry' });

    expect(tiktokPageProvider.getDetails).toHaveBeenCalledWith(
      expect.objectContaining({ postId: '7694185850497666335', platform: 'tiktok' }),
      { userId: source.userId },
    );
    expect(mockCache).toHaveBeenCalledWith(
      source.id,
      expect.any(String),
      expect.objectContaining({
        deferredLinkRead: expect.objectContaining({
          ocrText: expect.stringContaining('Visit Manteigaria in Lisbon'),
          providers: [expect.objectContaining({ provider: 'tiktok-page', status: 'ok' })],
          details: expect.objectContaining({ caption: 'Visit Manteigaria in Lisbon' }),
        }),
      }),
    );
    expect(mockExtractFromText).toHaveBeenCalledWith(
      expect.stringContaining('Visit Manteigaria in Lisbon'),
      'tiktok',
      expect.any(String),
    );
    expect(result.completed).toBe(1);
  });

  it('creates the fresh TikTok POI even when text extraction misses the tagged hotel', async () => {
    const sourceLink = {
      platform: 'tiktok',
      kind: 'tiktok-video',
      postId: '7694185850497666335',
      handle: 'creator',
      canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      providers: [{ provider: 'tiktok-page', status: 'empty', reason: 'transient', fetchedAt: '2026-03-01T00:00:00.000Z' }],
    };
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Saved TikTok link',
      meta: {
        link: sourceLink,
      },
    });
    const details = {
      placeName: 'Hyatt Vivid Grand Island resort hotel',
      placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
      placeCategory: 'Accommodation',
      placeCity: 'Benito Juárez',
    };
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({ details });
    mockGetSourceById.mockResolvedValue({
      ...source,
      meta: { link: { ...sourceLink, details } },
    });
    mockExtractFromText.mockResolvedValue({ ...createMockExtractionResult(), places: [] });
    mockEnrichPlaces.mockImplementation(async (places: Array<Record<string, unknown>>) => places.map((place) => ({
      ...place, coords: { lat: 21.0833, lon: -86.7833 }, city: 'Cancún', address: null, googlePlaceId: 'ChIJ_hyatt',
    })));

    const result = await processQueue({ workerId: 'w_tiktok_poi' });

    expect(result.completed).toBe(1);
    expect(mockCreatePlaces).toHaveBeenCalledWith(
      [expect.objectContaining({
        name: 'Hyatt Vivid Grand Island resort hotel',
        kind: 'hotel',
        city: 'Cancún',
        address: details.placeAddress,
        coords: { lat: 21.0833, lon: -86.7833 },
      })],
      source.id,
      source.userId,
    );
    expect(mockEnrichPlaces).toHaveBeenCalledWith(
      [expect.objectContaining({ name: details.placeName, address: details.placeAddress, city: null })],
      source.userId,
      expect.any(AbortSignal),
      { allowNameOnly: true },
    );
  });

  it('reconciles the tagged Hyatt resort-hotel name with the extracted Cancun hotel', async () => {
    const sourceLink = {
      platform: 'tiktok',
      kind: 'tiktok-video',
      postId: '7694185850497666335',
      handle: 'creator',
      canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      providers: [{ provider: 'tiktok-page', status: 'empty', reason: 'transient', fetchedAt: '2026-03-01T00:00:00.000Z' }],
    };
    const source = createMockSource({
      type: 'url',
      uri: sourceLink.canonicalUrl,
      ocrText: 'Saved TikTok link',
      meta: { link: sourceLink },
    });
    const details = {
      placeName: 'Hyatt Vivid Grand Island resort hotel',
      placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
      placeCategory: 'Accommodation',
      placeCity: 'Benito Juárez',
    };
    const extractedPlace = {
      ...createMockExtractionResult().places[0],
      name: 'Hyatt Vivid Grand Island',
      kind: 'hotel' as const,
      city: 'Cancún',
      country: 'Mexico',
      address: null,
    };
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({ details });
    mockGetSourceById.mockResolvedValue({ ...source, meta: { link: { ...sourceLink, details } } });
    mockExtractFromText.mockResolvedValue({ ...createMockExtractionResult(), places: [extractedPlace] });
    mockEnrichPlaces.mockImplementation(async (places: Array<Record<string, unknown>>) => places.map((place) => ({
      ...place,
      coords: { lat: 21.1772907, lon: -86.8075708 },
      city: 'Cancún',
      address: 'Google formatted address',
      country: 'Mexico',
      googlePlaceId: 'ChIJ_hyatt',
    })));

    const result = await processQueue({ workerId: 'w_tiktok_hyatt_reconcile' });

    expect(result.completed).toBe(1);
    expect(mockEnrichPlaces).toHaveBeenCalledWith(
      [expect.objectContaining({
        name: 'Hyatt Vivid Grand Island',
        kind: 'hotel',
        city: 'Cancún',
        country: 'Mexico',
        address: details.placeAddress,
      })],
      source.userId,
      expect.any(AbortSignal),
      { allowNameOnly: true },
    );
    expect(mockCreatePlaces).toHaveBeenCalledWith(
      [expect.objectContaining({
        name: 'Hyatt Vivid Grand Island',
        city: 'Cancún',
        country: 'Mexico',
        address: details.placeAddress,
        coords: { lat: 21.1772907, lon: -86.8075708 },
      })],
      source.id,
      source.userId,
    );
    const [savedPlaces] = mockCreatePlaces.mock.calls.at(-1)!;
    expect(savedPlaces).toHaveLength(1);
  });

  it('matches a carousel slide to known places without Google enrichment or new places', async () => {
    const source = createMockSource({
      id: 'src_known_photo',
      type: 'screenshot',
      uri: 'https://store.public.blob.vercel-storage.com/carousel-slide.jpg',
      meta: {
        uploadInfo: { originalName: 'slide.jpg', mimeType: 'image/jpeg' },
        tiktokPhotoImport: {
          postId: '7694185850497666335',
          postUrl: 'https://www.tiktok.com/@creator/photo/7694185850497666335',
          handle: 'creator',
          index: 0,
          knownPlaceIds: ['plc_known'],
        },
      },
    });
    queueOf(source);
    mockCreatePlaces.mockResolvedValue(Object.assign([], { createdCount: 0 }));

    const result = await processQueue({ workerId: 'w_known_photo' });

    expect(mockExtractFromImage).toHaveBeenCalledTimes(1);
    expect(mockEnrichPlaces).not.toHaveBeenCalled();
    expect(mockCreatePlaces).toHaveBeenCalledWith(
      [expect.objectContaining({ name: 'Test Restaurant', googlePlaceId: null })],
      source.id,
      source.userId,
    );
    expect(result.completed).toBe(1);
  });

  it('persists a successful deferred TikTok page read before extraction', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Social link: https://www.tiktok.com/@creator/video/7694185850497666335',
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
          providers: [{
            provider: 'tiktok-page',
            status: 'empty',
            reason: 'throttled',
            fetchedAt: '2026-03-01T00:00:00.000Z',
          }],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({
      details: {
        caption: 'Paste-free caption from the page',
        author: 'Creator',
        title: 'Lisbon walk',
        contentKind: 'video',
      },
    });

    await processQueue({ workerId: 'w_tiktok_persist' });

    const deferredCall = mockCache.mock.calls.find(
      (call) => call[2] && typeof call[2] === 'object' && 'deferredLinkRead' in call[2],
    );
    expect(deferredCall).toBeDefined();
    expect(deferredCall?.[2]).toMatchObject({
      deferredLinkRead: {
        ocrText: expect.stringContaining('Paste-free caption from the page'),
        providers: [{
          provider: 'tiktok-page',
          status: 'ok',
          details: expect.objectContaining({ caption: 'Paste-free caption from the page' }),
        }],
        details: expect.objectContaining({ caption: 'Paste-free caption from the page' }),
        title: 'Lisbon walk',
        author: 'Creator',
      },
    });
    expect(mockExtractFromText).toHaveBeenCalled();
  });

  it('feeds the deferred page caption to the extractor even when a caption was pasted at save time', async () => {
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: 'Social link: https://www.tiktok.com/@creator/video/7694185850497666335',
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          canonicalUrl: 'https://www.tiktok.com/@creator/video/7694185850497666335',
          captionText: 'best tarts',
          providers: [{
            provider: 'tiktok-page',
            status: 'empty',
            reason: 'throttled',
            fetchedAt: '2026-03-01T00:00:00.000Z',
          }],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({
      details: {
        caption: 'The custard tarts at Manteigaria in Lisbon #lisbon',
        placeName: 'Manteigaria',
        contentKind: 'video',
      },
    });

    await processQueue({ workerId: 'w_tiktok_caption' });

    expect(mockExtractFromText).toHaveBeenCalledWith(
      expect.stringContaining('The custard tarts at Manteigaria in Lisbon'),
      'tiktok',
      expect.any(String),
    );
    const deferredCall = mockCache.mock.calls.find(
      (call) => call[2] && typeof call[2] === 'object' && 'deferredLinkRead' in call[2],
    );
    expect(deferredCall?.[2]).toMatchObject({
      deferredLinkRead: {
        details: expect.objectContaining({ caption: 'The custard tarts at Manteigaria in Lisbon #lisbon' }),
      },
    });
  });

  it('treats a 5xx from blob storage as an interruption, not a bad screenshot', async () => {
    queueOf(createMockSource());
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 502, headers: { get: () => null } });

    await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
    );
  });

  it('treats a blob download that hits its own timeout as an interruption', async () => {
    queueOf(createMockSource());
    // What AbortSignal.timeout rejects with: the item watchdog never fired, so
    // classification has to recognise the timeout on its own.
    const timedOut = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    });
    (global.fetch as jest.Mock).mockRejectedValue(timedOut);

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
  });

  it('cancels a hanging private Blob download when the item watchdog fires', async () => {
    jest.useFakeTimers();
    try {
      const privateUri = 'https://travel-dream.private.blob.vercel-storage.com/tiktok-imports/u/photo.jpg';
      queueOf(createMockSource({
        uri: privateUri,
        meta: { tiktokPhotoImport: true, uploadInfo: { originalName: 'photo.jpg' } },
      }));

      let sawAbortSignal = false;
      mockGetPrivateBlob.mockImplementation((_url: string, _etag?: string | null, abortSignal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          if (!abortSignal) return;
          sawAbortSignal = true;
          const fail = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          if (abortSignal.aborted) fail();
          else abortSignal.addEventListener('abort', fail, { once: true });
        })
      );

      const run = processQueue({ workerId: 'w_private_abort' });
      await jest.advanceTimersByTimeAsync(QUEUE_CONFIG.itemMaxBudgetMs + 1_000);
      const result = await run;

      expect(sawAbortSignal).toBe(true);
      expect(mockGetPrivateBlob).toHaveBeenCalled();
      expect(mockInterruption).toHaveBeenCalledTimes(1);
      expect(mockFailure).not.toHaveBeenCalled();
      expect(result.interrupted).toBe(1);
      expect(result.failed).toBe(0);
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('writes a private import thumbnail to one fixed key, so a regeneration cannot orphan it', async () => {
    const originalResponse = (global as unknown as { Response: unknown }).Response;
    (global as unknown as { Response: unknown }).Response = StreamResponse;
    try {
      const privateUri = 'https://travel-dream.private.blob.vercel-storage.com/tiktok-imports/u/photo.jpg';
      queueOf(createMockSource({
        uri: privateUri,
        meta: {
          tiktokPhotoImport: { postId: '7694185850497666335', postUrl: 'https://www.tiktok.com/@creator/photo/7694185850497666335', handle: 'creator', index: 0 },
          uploadInfo: { originalName: 'photo.jpg' },
        },
      }));
      mockGetPrivateBlob.mockResolvedValue({
        statusCode: 200,
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(8));
            controller.close();
          },
        }),
        blob: { contentType: 'image/jpeg', size: 8, etag: '"private-etag"' },
      });
      mockPutPrivateBlob.mockResolvedValue({
        url: 'https://travel-dream.private.blob.vercel-storage.com/thumbnails/user_test-1/src_test-1_thumb.jpg',
      });

      await processQueue({ workerId: 'w_private_thumb' });

      expect(reserveSpend).toHaveBeenCalledWith('blob-bytes', 'user_test-1', Buffer.byteLength('thumb'));
      expect(mockPutPrivateBlob).toHaveBeenCalledTimes(1);
      expect(mockPutPrivateBlob).toHaveBeenCalledWith(
        'thumbnails/user_test-1/src_test-1_thumb.jpg',
        expect.any(Buffer),
        'image/jpeg',
        { overwrite: true },
      );
      expect(mockCache).toHaveBeenCalledWith(
        'src_test-1',
        expect.any(String),
        expect.objectContaining({
          thumbnailUrl: 'https://travel-dream.private.blob.vercel-storage.com/thumbnails/user_test-1/src_test-1_thumb.jpg',
        }),
      );
    } finally {
      (global as unknown as { Response: unknown }).Response = originalResponse;
    }
  });

  it('does not read a provider result that carries only a cached response as link details', async () => {
    const fallback = 'Social link: https://www.tiktok.com/@creator/video/7694185850497666335';
    const source = createMockSource({
      type: 'url',
      uri: 'https://www.tiktok.com/@creator/video/7694185850497666335',
      ocrText: fallback,
      meta: {
        platform: 'tiktok',
        link: {
          platform: 'tiktok',
          kind: 'tiktok-video',
          postId: '7694185850497666335',
          handle: 'creator',
          providers: [],
        },
      },
    });
    queueOf(source);
    (tiktokPageProvider.getDetails as jest.Mock).mockResolvedValue({
      cachedResponse: { version: '1.0', type: 'video' },
    });

    await processQueue({ workerId: 'w_cached_only' });

    // The provider's cached payload is not link details, so the item extracts
    // from the text that was saved with the link.
    expect(mockExtractFromText).toHaveBeenCalledWith(fallback, 'tiktok', expect.any(String));
    expect(JSON.stringify(mockCache.mock.calls)).not.toContain('cachedResponse');
  });

  it('treats a network drop wrapped by the Gemini SDK as an interruption', async () => {
    queueOf(createMockSource());
    mockExtractFromImage.mockRejectedValue(
      new Error(
        '[GoogleGenerativeAI Error]: Error fetching from https://generativelanguage.googleapis.com/v1beta/models: fetch failed'
      )
    );

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
  });

  // ── The database is infrastructure, not a verdict ────────────────────
  //
  // `withErrorHandling` rethrows a friendlier Error with the driver's error as
  // `cause`, which is what makes these classifiable at all.

  function wrappedDbError(message: string, driverError: Error) {
    return Object.assign(new Error(message), { cause: driverError });
  }

  it('treats a locked database while completing the item as an interruption', async () => {
    queueOf(createMockSource());
    mockComplete.mockRejectedValue(
      wrappedDbError(
        'Database operation failed in completeSource: SQLITE_BUSY: database is locked',
        Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' })
      )
    );

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
    expect(result.failed).toBe(0);
  });

  it('treats a dropped Turso connection while writing places as an interruption', async () => {
    queueOf(createMockSource());
    mockCreatePlaces.mockRejectedValue(
      wrappedDbError(
        'Database operation failed in createPlacesFromPipeline: Hrana: stream not found',
        Object.assign(new Error('Hrana: stream not found'), { code: 'HRANA_PROTO_ERROR' })
      )
    );

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
  });

  it('still counts an attempt for a constraint violation, which is a real defect', async () => {
    queueOf(createMockSource());
    mockCreatePlaces.mockRejectedValue(
      wrappedDbError(
        'Referenced entity does not exist: FOREIGN KEY constraint failed',
        Object.assign(new Error('FOREIGN KEY constraint failed'), {
          code: 'SQLITE_CONSTRAINT_FOREIGNKEY',
        })
      )
    );

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockFailure).toHaveBeenCalledTimes(1);
    expect(mockInterruption).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
  });

  it('marks an oversized screenshot as a genuine failure', async () => {
    queueOf(createMockSource());
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => String(QUEUE_CONFIG.maxImageBytes + 1) },
      body: new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }),
    });

    await processQueue({ workerId: 'w_test' });

    expect(mockFailure).toHaveBeenCalledTimes(1);
    expect(mockInterruption).not.toHaveBeenCalled();
  });

  // ── Clock discipline ─────────────────────────────────────────────────

  it('does not claim anything when less than one item budget of clock is left', async () => {
    queueOf(createMockSource());

    const result = await processQueue({
      workerId: 'w_test',
      deadlineAt: Date.now() + QUEUE_CONFIG.itemMinBudgetMs - 1_000,
    });

    expect(mockClaim).not.toHaveBeenCalled();
    expect(result.claimed).toBe(0);
    expect(result.stoppedBecause).toBe('deadline');
  });

  it('reclaims leases stranded by a killed run before claiming new work', async () => {
    mockReclaim.mockResolvedValue({ requeued: 3, stalled: 1, ids: ['a', 'b', 'c', 'd'] });
    queueOf();

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockReclaim).toHaveBeenCalledTimes(1);
    expect(result.reclaimed).toEqual({ requeued: 3, stalled: 1 });
    expect(result.stalled).toBe(1);
  });

  // ── Not paying twice ─────────────────────────────────────────────────

  it('reuses a cached extraction after an interruption instead of calling Gemini again', async () => {
    const extraction = createMockExtractionResult();
    queueOf(
      createMockSource({
        meta: {
          uploadInfo: { originalName: 'photo.jpg' },
          massUpload: { extraction, extractedAt: '2026-01-01T00:00:00.000Z', thumbnailUrl: 'https://x/thumb.jpg' },
        },
      })
    );

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockExtractFromImage).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled(); // the screenshot is not re-downloaded either
    expect(result.completed).toBe(1);
  });

  it('caches the extraction as soon as it is paid for, before enrichment can fail', async () => {
    queueOf(createMockSource());
    mockEnrichPlaces.mockRejectedValue(new GooglePlacesUnavailableError('down'));

    await processQueue({ workerId: 'w_test' });

    expect(mockCache).toHaveBeenCalledWith(
      'src_test-1',
      expect.any(String),
      expect.objectContaining({ extraction: expect.anything() })
    );
  });

  // ── Concurrency safety ───────────────────────────────────────────────

  it('does not count a completed item when the lease was lost', async () => {
    queueOf(createMockSource());
    mockComplete.mockResolvedValue(false);

    const result = await processQueue({ workerId: 'w_test' });

    expect(result.completed).toBe(0);
    expect(result.leaseLost).toBe(1);
    expect(mockFailure).not.toHaveBeenCalled();
  });

  it('treats losing the lease mid-item as an interruption', async () => {
    queueOf(createMockSource());
    mockEnriching.mockResolvedValue(false);

    const result = await processQueue({ workerId: 'w_test' });

    expect(mockInterruption).toHaveBeenCalledTimes(1);
    expect(mockFailure).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(1);
  });

  it('gives every claimed item its own lease id', async () => {
    queueOf(createMockSource({ id: 'src_a' }), createMockSource({ id: 'src_b' }));

    await processQueue({ workerId: 'w_test' });

    const leases = mockClaim.mock.calls.map(([leaseId]) => leaseId);
    expect(new Set(leases).size).toBe(leases.length);
    expect(leases.every((l: string) => l.startsWith('w_test:'))).toBe(true);
  });

  it('completes normally and reports places created', async () => {
    queueOf(createMockSource());
    mockCreatePlaces.mockResolvedValue(Object.assign(
      [{ id: 'plc_1' }, { id: 'plc_2' }],
      { createdCount: 2 }
    ));
    mockQueueDepth.mockResolvedValue(7);

    const result = await processQueue({ workerId: 'w_test' });

    expect(result.completed).toBe(1);
    expect(result.placesCreated).toBe(2);
    expect(result.remaining).toBe(7);
    expect(mockComplete).toHaveBeenCalledTimes(1);
  });

  it('keeps working when another run took every candidate it saw', async () => {
    const source = createMockSource();
    let call = 0;
    mockClaim.mockImplementation(async () => {
      call++;
      if (call <= 2) return { source: null, contended: true };
      if (call === 3) return { source, contended: false };
      return { source: null, contended: false };
    });

    const result = await processQueue({ workerId: 'w_test' });

    expect(result.claimed).toBe(1);
    expect(result.completed).toBe(1);
  });

  it('reports contention rather than an empty queue when it never wins a candidate', async () => {
    mockClaim.mockResolvedValue({ source: null, contended: true });

    const result = await processQueue({ workerId: 'w_test' });

    expect(result.stoppedBecause).toBe('contended');
    expect(mockClaim.mock.calls.length).toBeGreaterThan(QUEUE_CONFIG.claimContentionRetries);
  });

  it('keeps a Gemini result that lands in the grace, writing it before the lease is released', async () => {
    jest.useFakeTimers();
    try {
      queueOf(createMockSource());
      const extraction = createMockExtractionResult();
      let resolveLate: (value: unknown) => void = () => {};
      mockExtractFromImage.mockImplementation(
        () => new Promise((resolve) => { resolveLate = resolve; })
      );

      const run = processQueue({ workerId: 'w_test' });
      await jest.advanceTimersByTimeAsync(QUEUE_CONFIG.itemMaxBudgetMs + 1_000);

      // Watchdog fired, but the item still owns its lease while it waits.
      expect(mockInterruption).not.toHaveBeenCalled();

      resolveLate(extraction);
      await jest.advanceTimersByTimeAsync(QUEUE_CONFIG.lateExtractionGraceMs);
      const result = await run;

      // The clock-out is an interruption, never a verdict about the image...
      expect(result.interrupted).toBe(1);
      expect(result.failed).toBe(0);
      expect(mockFailure).not.toHaveBeenCalled();

      // ...and Gemini is not charged for it twice, because the write landed
      // while the lease that guards it was still held.
      expect(mockCache).toHaveBeenCalledWith(
        'src_test-1',
        expect.any(String),
        expect.objectContaining({ extraction })
      );
      expect(mockCache.mock.invocationCallOrder[0]).toBeLessThan(
        mockInterruption.mock.invocationCallOrder[0]
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('skips the grace entirely when the run has no clock left for it', async () => {
    jest.useFakeTimers();
    try {
      queueOf(createMockSource());
      const extraction = createMockExtractionResult();
      let resolveLate: (value: unknown) => void = () => {};
      mockExtractFromImage.mockImplementation(
        () => new Promise((resolve) => { resolveLate = resolve; })
      );

      const run = processQueue({
        workerId: 'w_test',
        deadlineAt: Date.now() + QUEUE_CONFIG.itemMinBudgetMs + 1_000,
      });
      await jest.advanceTimersByTimeAsync(QUEUE_CONFIG.itemMinBudgetMs + 2_000);
      const result = await run;

      expect(result.interrupted).toBe(1);
      expect(result.failed).toBe(0);
      expect(mockCache).not.toHaveBeenCalled();

      // Even a result that arrives later is not waited for: the run is done.
      resolveLate(extraction);
      await jest.advanceTimersByTimeAsync(QUEUE_CONFIG.lateExtractionGraceMs);
      expect(mockCache).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('contains a claim failure to the lane that hit it', async () => {
    const source = createMockSource();
    let call = 0;
    mockClaim.mockImplementation(async () => {
      call++;
      if (call === 1) {
        throw new Error('Database operation failed in claimNextQueuedSource: stream closed');
      }
      if (call === 2) return { source, contended: false };
      return { source: null, contended: false };
    });
    mockQueueDepth.mockResolvedValue(12);

    const result = await processQueue({ workerId: 'w_test' });

    // The other lanes kept their work, and the run still reports — which is what
    // lets the process route hand the baton on instead of waiting for the cron.
    expect(result.completed).toBe(1);
    expect(result.remaining).toBe(12);
    // The failure is surfaced, not swallowed.
    expect(result.claimErrors).toBe(1);
    expect(result.claimError).toMatch(/stream closed/);
    expect(result.stoppedBecause).toBe('claim-error');
  });

  it('contains an outcome-write failure to the lane that hit it', async () => {
    queueOf(createMockSource({ id: 'src_a' }), createMockSource({ id: 'src_b' }));
    // The Turso blip the classification handles, followed by the same unhealthy
    // database refusing the interruption write.
    mockComplete.mockImplementation(async (sourceId: string) => {
      if (sourceId === 'src_a') {
        throw Object.assign(
          new Error('Database operation failed in completeSource: SQLITE_BUSY: database is locked'),
          { cause: Object.assign(new Error('SQLITE_BUSY'), { code: 'SQLITE_BUSY' }) }
        );
      }
      return true;
    });
    mockInterruption.mockRejectedValue(
      new Error('Database operation failed in recordSourceInterruption: stream closed')
    );
    mockQueueDepth.mockResolvedValue(9);

    const result = await processQueue({ workerId: 'w_test' });

    // The other lane finished its screenshot and the run still reports, which is
    // what lets the process route hand the baton on.
    expect(result.completed).toBe(1);
    expect(result.remaining).toBe(9);
    // Surfaced, not swallowed — and never counted as a verdict about the image.
    expect(result.outcomeErrors).toBe(1);
    expect(result.outcomeError).toMatch(/stream closed/);
    expect(result.stoppedBecause).toBe('outcome-error');
    expect(result.failed).toBe(0);
    expect(mockFailure).not.toHaveBeenCalled();
  });

  it('still reports the run when the final queue-depth read fails', async () => {
    queueOf(createMockSource());
    mockQueueDepth.mockRejectedValue(new Error('Database operation failed in getQueueDepth: SQLITE_BUSY'));

    const result = await processQueue({ workerId: 'w_test' });

    expect(result.completed).toBe(1);
    expect(result.remaining).toBe(0);
  });

  it('stops at maxItems', async () => {
    queueOf(...Array.from({ length: 10 }, (_, i) => createMockSource({ id: `src_${i}` })));

    const result = await processQueue({ workerId: 'w_test', maxItems: 2 });

    expect(result.claimed).toBe(2);
    expect(result.stoppedBecause).toBe('max-items');
  });
});
