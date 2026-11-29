import type {
  CanonicalSocialLink,
  LinkDetails,
  LinkProviderContext,
  LinkProviderReason,
  LinkProviderResult,
  LinkResolution,
} from '@/types/link-import';
import { checkRateLimit, getRateLimitRemaining } from '@/lib/rate-limit';
import type { LinkDetailsProvider } from '../details';
import { parseSocialLink } from '../url';
import {
  getInstagramPreviewGuardrails,
  INSTAGRAM_PREVIEW_CACHE_TTLS,
  INSTAGRAM_PREVIEW_LOGIN_WALL_LIMIT,
  type InstagramPreviewGuardrails,
} from '../instagram-preview-guardrails';
import { InstagramPreviewMetadataSchema, type InstagramPreviewMetadata } from '../instagram-preview-schemas';

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT_MS = 8_000;
const READ_BUDGET_MS = 25_000;
const SHARE_RESOLUTION_BUDGET_MS = 15_000;
const LOGIN_TEXT_MARKER = /log\s*in\s+to\s+(?:continue|view|see|instagram)|log\s*into\s+(?:continue|view|see|instagram)|login\s+to\s+(?:continue|view|see)|sign\s+up\s+to\s+see/i;
const CHALLENGE_TEXT_MARKER = /challenge_required|temporarily\s+blocked|request\s+blocked|please\s+wait\s+a\s+few\s+minutes/i;
const LOGIN_DESCRIPTION = /create\s+an\s+account\s+or\s+log\s*in\s+to\s+instagram|share\s+what\s+you'?re\s+into\s+with\s+the\s+people\s+who\s+get\s+you/i;
const LOGIN_PATH = /^\/accounts/i;
const CHALLENGE_PATH = /^\/challenge/i;
const LOGIN_TITLE_MARKER = /^(?:log\s*in|login|sign\s*up)\s*[•·|–—-]\s*instagram$/i;
const GENERIC_ACCOUNT_TITLE = /^instagram\s*\(@instagram\)\s*[•·|–—-]\s*instagram\s+photos\s+and\s+videos$/i;
const LOGIN_WORD = /^(?:log\s*in|login|sign\s*up)$/i;
const HANDLE_IN_TITLE = /\(@([a-z\d._]{1,64})\)|(?:-|–|—)\s*([a-z\d._]{1,64})\s+on\s/i;
const HANDLE_IN_DESCRIPTION = /\(@([a-z\d._]{1,64})\)|^\s*\d[\d,.]*\s*[KMB]?\s+likes?,\s*\d[\d,.]*\s*[KMB]?\s+comments?\s*[-–—]\s*([a-z\d._]{1,64})\s+on\s/i;
const CONTENT_HOSTS = new Set(['www.instagram.com', 'instagram.com']);
const USER_AGENT = 'TravelDreamLinkPreview/1.0 (+https://tabidreams.com)';
const REQUEST_HEADERS = {
  'user-agent': USER_AGENT,
  accept: 'text/html,application/xhtml+xml',
  'accept-language': 'en',
  'accept-encoding': 'gzip, br',
} as const;
const DEFAULT_TEST_POSTS = [
  'https://www.instagram.com/p/CQdSTP1CJ5z/',
  'https://www.instagram.com/reel/DLHx_WNoXoY/',
] as const;

type Fetcher = typeof fetch;
type AllowanceCheck = boolean | 'unreadable';
type FetchOutcome =
  | { kind: 'body'; body: string; status: number }
  | { kind: 'http'; status: number; body?: string }
  | { kind: 'throttled' }
  | { kind: 'login' }
  | { kind: 'blocked' }
  | { kind: 'daily-limit' }
  | { kind: 'allowance-unreadable' }
  | { kind: 'deadline' }
  | { kind: 'redirect-error' }
  | { kind: 'too-large' }
  | { kind: 'network-error' };

interface ProviderDeps {
  enabled?: () => boolean;
  getGuardrails?: () => InstagramPreviewGuardrails | null;
  hasDailyAllowance?: (userId: string) => Promise<AllowanceCheck>;
  chargeDailyRequest?: (userId: string) => Promise<AllowanceCheck>;
  fetcher?: Fetcher;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

type ParseOutcome =
  | { ok: true; details: LinkDetails }
  | { ok: false; reason: 'blocked' | 'format_changed'; wall: 'login' | 'challenge' | null };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultEnabled(): boolean {
  return process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED === 'true';
}

async function defaultHasDailyAllowance(userId: string): Promise<AllowanceCheck> {
  const remaining = await getRateLimitRemaining(`user:${userId}`, 'instagram-preview');
  if (remaining === null) return 'unreadable';
  return remaining > 0;
}

async function defaultChargeDailyRequest(userId: string): Promise<AllowanceCheck> {
  const result = await checkRateLimit(`user:${userId}`, 'instagram-preview');
  if (result.limit <= 0) return 'unreadable';
  return result.success;
}

function allowanceDenial(check: AllowanceCheck): FetchOutcome | null {
  if (check === true) return null;
  return check === false ? { kind: 'daily-limit' } : { kind: 'allowance-unreadable' };
}

function allowedInstagramPageUrl(rawUrl: string): URL | null {
  try {
    const url = new URL(rawUrl);
    if (
      url.protocol !== 'https:' ||
      !CONTENT_HOSTS.has(url.hostname.toLowerCase()) ||
      url.username || url.password || url.port
    ) return null;
    return url;
  } catch {
    return null;
  }
}

function postPath(kind: CanonicalSocialLink['kind']): string | null {
  if (kind === 'instagram-video') return 'tv';
  if (kind === 'instagram-reel') return 'reel';
  if (kind === 'instagram-post') return 'p';
  return null;
}

function postFetchUrl(link: CanonicalSocialLink): string | null {
  const path = postPath(link.kind);
  if (!path || !link.postId || !/^[A-Za-z0-9_-]{5,32}$/.test(link.postId)) return null;
  return `https://www.instagram.com/${path}/${encodeURIComponent(link.postId)}/`;
}

function shortcodeLink(
  original: CanonicalSocialLink,
  kind: CanonicalSocialLink['kind'],
  postId: string,
): CanonicalSocialLink | null {
  const path = postPath(kind);
  if (!path || !/^[A-Za-z0-9_-]{5,32}$/.test(postId)) return null;
  const parsed = parseSocialLink(`https://www.instagram.com/${path}/${encodeURIComponent(postId)}/`);
  if (!parsed.supported || parsed.link.platform !== 'instagram') return null;
  return { ...parsed.link, originalUrl: original.originalUrl };
}

function shareTokenFrom(link: CanonicalSocialLink): string | undefined {
  const url = allowedInstagramPageUrl(link.canonicalUrl);
  if (!url) return undefined;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments[0]?.toLowerCase() !== 'share' || segments.length < 2) return undefined;
  return segments[segments.length - 1];
}

async function readBoundedBody(response: Response): Promise<string | 'too-large'> {
  const contentLength = Number(response.headers.get('content-length') ?? 0);
  if (contentLength > MAX_PAGE_BYTES) return 'too-large';
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > MAX_PAGE_BYTES) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function reserveRequestSlot(
  guardrails: InstagramPreviewGuardrails,
  wait: boolean,
  sleep: (ms: number) => Promise<void>,
  remainingMs: () => number,
): Promise<string | null> {
  const slot = await guardrails.reserveRequestSlot();
  if (slot) return slot;
  if (!wait) return null;
  for (let elapsed = 0; elapsed < INSTAGRAM_PREVIEW_CACHE_TTLS.throttle; elapsed += 500) {
    if (remainingMs() <= 500) return null;
    await sleep(500);
    const retrySlot = await guardrails.reserveRequestSlot();
    if (retrySlot) return retrySlot;
  }
  return null;
}

async function requestInstagramHtml(
  initialUrl: string,
  guardrails: InstagramPreviewGuardrails,
  options: {
    fetcher: Fetcher;
    sleep: (ms: number) => Promise<void>;
    waitForSlot: boolean;
    remainingMs: () => number;
    beforeSlotReserved: () => Promise<AllowanceCheck>;
    afterSlotReserved: () => Promise<AllowanceCheck>;
  },
): Promise<FetchOutcome> {
  let current = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const checkedUrl = allowedInstagramPageUrl(current);
    if (!checkedUrl) return { kind: 'redirect-error' };
    if (options.remainingMs() <= 0) return { kind: 'deadline' };
    const before = allowanceDenial(await options.beforeSlotReserved());
    if (before) return before;
    const slot = await reserveRequestSlot(
      guardrails, options.waitForSlot || hop > 0, options.sleep, options.remainingMs,
    );
    if (!slot) return { kind: 'throttled' };
    const releaseSlot = async () => {
      await guardrails.releaseRequestSlot(slot);
    };
    const timeLeft = options.remainingMs();
    if (timeLeft <= 0) {
      await releaseSlot();
      return { kind: 'deadline' };
    }
    let allowed: AllowanceCheck;
    try {
      allowed = await options.afterSlotReserved();
    } catch (error) {
      await releaseSlot();
      throw error;
    }
    const after = allowanceDenial(allowed);
    if (after) {
      await releaseSlot();
      return after;
    }

    let response: Response;
    try {
      response = await options.fetcher(checkedUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, timeLeft)),
        headers: REQUEST_HEADERS,
      });
    } catch {
      return { kind: 'network-error' };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      let next: URL | null = null;
      try {
        next = location ? allowedInstagramPageUrl(new URL(location, checkedUrl).toString()) : null;
      } catch {
        next = null;
      }
      if (!next || hop === MAX_REDIRECTS) return { kind: 'redirect-error' };
      if (CHALLENGE_PATH.test(next.pathname)) return { kind: 'blocked' };
      if (LOGIN_PATH.test(next.pathname)) return { kind: 'login' };
      current = next.toString();
      continue;
    }
    if (response.status >= 500) return { kind: 'http', status: response.status };
    if (!response.ok && response.status !== 401 && response.status !== 403 && response.status !== 429) {
      return { kind: 'http', status: response.status };
    }

    let body: string | 'too-large';
    try {
      body = await readBoundedBody(response);
    } catch {
      return { kind: 'network-error' };
    }
    if (body === 'too-large') return { kind: 'too-large' };
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      return { kind: 'http', status: response.status, body };
    }
    return { kind: 'body', body, status: response.status };
  }
  return { kind: 'redirect-error' };
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#(?:x[\da-f]+|\d+)|amp|quot|apos|lt|gt|nbsp);/gi, (match, entity: string) => {
    const named: Record<string, string> = {
      amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ',
    };
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x';
      const number = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      try {
        return Number.isFinite(number) ? String.fromCodePoint(number) : match;
      } catch {
        return match;
      }
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

function parseTagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const expression = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const match of tag.matchAll(expression)) attrs[match[1].toLowerCase()] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
  return attrs;
}

function metadataFromHtml(body: string): InstagramPreviewMetadata | null {
  const raw: Record<string, string> = {};
  for (const match of body.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseTagAttributes(match[0]);
    const key = (attrs.property ?? attrs.name ?? '').toLowerCase();
    const value = attrs.content;
    if (!key || value === undefined) continue;
    const field: Record<string, string> = {
      'og:title': 'ogTitle',
      'og:description': 'ogDescription',
      'twitter:title': 'twitterTitle',
      'twitter:description': 'twitterDescription',
      description: 'description',
    };
    if (field[key] && !raw[field[key]]) raw[field[key]] = value;
  }
  const parsed = InstagramPreviewMetadataSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function nonEmpty(value: string | undefined, maxLength = 8_000): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function visiblePageText(body: string): string {
  return decodeHtmlEntities(body
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<meta\b[^>]*>/gi, ' ')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, ' ')
    .replace(/<[^>]+>/g, ' '));
}

function isLoginTitle(value: string): boolean {
  const trimmed = value.trim();
  return LOGIN_TITLE_MARKER.test(trimmed) || GENERIC_ACCOUNT_TITLE.test(trimmed);
}

function isGenericInstagramName(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.toLowerCase() === 'instagram' || isLoginTitle(trimmed) || LOGIN_WORD.test(trimmed);
}

function authorHandleFrom(metadata: InstagramPreviewMetadata): string | undefined {
  const candidates: Array<[string | undefined, RegExp]> = [
    [metadata.twitterTitle, HANDLE_IN_TITLE],
    [metadata.ogTitle, HANDLE_IN_TITLE],
    [metadata.ogDescription, HANDLE_IN_DESCRIPTION],
    [metadata.twitterDescription, HANDLE_IN_DESCRIPTION],
  ];
  for (const [candidate, pattern] of candidates) {
    if (!candidate) continue;
    const match = pattern.exec(candidate);
    const handle = match?.[1] ?? match?.[2];
    if (handle && handle.toLowerCase() !== 'instagram') return handle.toLowerCase();
  }
  return undefined;
}

function authorNameFrom(metadata: InstagramPreviewMetadata): string | undefined {
  const twitter = nonEmpty(metadata.twitterTitle, 300);
  if (twitter && !isGenericInstagramName(twitter)) {
    const name = twitter.replace(/\s*\(@[a-z\d._]{1,64}\)/i, '').replace(/\s*[•|–-]\s*Instagram.*$/i, '').trim();
    if (name && !isGenericInstagramName(name)) return name;
  }
  const openGraph = nonEmpty(metadata.ogTitle, 1_500);
  if (openGraph) {
    const name = openGraph.split(/\s+on\s+Instagram\s*:/i, 1)[0].trim();
    if (name && !isGenericInstagramName(name)) return name;
  }
  return undefined;
}

function parsePreview(body: string): ParseOutcome {
  const metadata = metadataFromHtml(body);
  if (!metadata) return { ok: false, reason: 'format_changed', wall: null };
  const rawTitle = nonEmpty(metadata.ogTitle, 1_500) ?? nonEmpty(metadata.twitterTitle, 500);
  const loginTitle = rawTitle !== undefined && isLoginTitle(rawTitle);
  const title = rawTitle && !isGenericInstagramName(rawTitle) ? rawTitle : undefined;
  let caption: string | undefined;
  let hasLoginDescription = false;
  for (const candidate of [metadata.ogDescription, metadata.twitterDescription]) {
    const value = nonEmpty(candidate, 8_000);
    if (!value) continue;
    if (LOGIN_DESCRIPTION.test(value)) {
      hasLoginDescription = true;
      continue;
    }
    caption = value;
    break;
  }
  const description = nonEmpty(metadata.description, 8_000);
  if (description && LOGIN_DESCRIPTION.test(description)) hasLoginDescription = true;
  const author = authorNameFrom(metadata);
  const authorHandle = authorHandleFrom(metadata);
  const details: LinkDetails = {
    ...(caption ? { caption } : {}),
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(authorHandle ? { authorHandle } : {}),
  };
  if (Object.keys(details).length > 0) return { ok: true, details };
  const pageText = visiblePageText(body);
  const wall: 'login' | 'challenge' | null =
    CHALLENGE_TEXT_MARKER.test(pageText)
      ? 'challenge'
      : loginTitle || hasLoginDescription || LOGIN_TEXT_MARKER.test(pageText)
        ? 'login'
        : null;
  return { ok: false, reason: wall ? 'blocked' : 'format_changed', wall };
}

async function cacheNegative(
  guardrails: InstagramPreviewGuardrails,
  postId: string,
  reason: LinkProviderReason,
  ttlMs: number,
): Promise<void> {
  const existing = await guardrails.getCache(postId);
  if (existing?.details) return;
  await guardrails.setCache(postId, { reason }, ttlMs);
}

async function recordLoginWall(
  guardrails: InstagramPreviewGuardrails,
  postId: string,
): Promise<void> {
  await cacheNegative(guardrails, postId, 'blocked', INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
  const walledPosts = await guardrails.recordLoginWall(postId);
  if (walledPosts >= INSTAGRAM_PREVIEW_LOGIN_WALL_LIMIT) await guardrails.openBreaker();
}

async function recordShareLoginWall(
  guardrails: InstagramPreviewGuardrails,
  shareToken: string,
): Promise<void> {
  const existing = await guardrails.getShareCache(shareToken);
  if (!existing?.kind) {
    await guardrails.setShareCache(shareToken, { reason: 'blocked' }, INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
  }
  const walledShares = await guardrails.recordLoginWall(shareToken);
  if (walledShares >= INSTAGRAM_PREVIEW_LOGIN_WALL_LIMIT) await guardrails.openBreaker();
}

export function createInstagramPreviewProvider(deps: ProviderDeps = {}): LinkDetailsProvider {
  const enabled = deps.enabled ?? defaultEnabled;
  const getGuardrails = deps.getGuardrails ?? getInstagramPreviewGuardrails;
  const hasDailyAllowance = deps.hasDailyAllowance ?? defaultHasDailyAllowance;
  const chargeDailyRequest = deps.chargeDailyRequest ?? defaultChargeDailyRequest;
  const fetcher = deps.fetcher ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;

  async function read(link: CanonicalSocialLink, context: LinkProviderContext = {}): Promise<LinkProviderResult> {
    if (!enabled()) return { empty: true, reason: 'disabled' };
    if (link.platform !== 'instagram' || !['instagram-post', 'instagram-reel', 'instagram-video'].includes(link.kind)) {
      return { empty: true, reason: 'unavailable' };
    }
    const url = postFetchUrl(link);
    if (!url || !allowedInstagramPageUrl(url)) return { empty: true, reason: 'unavailable' };
    const guardrails = getGuardrails();
    const userId = context.userId;
    if (!guardrails || !userId) return { empty: true, reason: 'safety_unavailable' };

    try {
      if (!context.forceRefresh) {
        const cached = await guardrails.getCache(link.postId!);
        if (cached) return {
          ...(cached.details ? { details: cached.details } : {}),
          empty: !cached.details,
          ...(cached.reason ? { reason: cached.reason } : {}),
        };
      }
      if (await guardrails.isBreakerOpen()) return { empty: true, reason: 'blocked' };

      const deadline = now() + READ_BUDGET_MS;
      const remainingMs = () => deadline - now();
      const outOfTime: LinkProviderResult = { empty: true, reason: 'transient' };
      let attempt = 0;
      let chargedDaily = false;
      while (attempt < 2) {
        if (attempt > 0) {
          const backoff = 2_000 + Math.round(random() * 500);
          if (remainingMs() <= backoff) return outOfTime;
          await sleep(backoff);
        }
        const outcome = await requestInstagramHtml(url, guardrails, {
          fetcher,
          sleep,
          waitForSlot: attempt > 0 || context.waitForSlot === true,
          remainingMs,
          beforeSlotReserved: async () => chargedDaily || hasDailyAllowance(userId),
          afterSlotReserved: async () => {
            if (chargedDaily) return true;
            const charged = await chargeDailyRequest(userId);
            if (charged === true) chargedDaily = true;
            return charged;
          },
        });
        if (outcome.kind === 'login') {
          await recordLoginWall(guardrails, link.postId!);
          return { empty: true, reason: 'blocked' };
        }
        if (outcome.kind === 'blocked') {
          await guardrails.openBreaker();
          await cacheNegative(guardrails, link.postId!, 'blocked', INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
          return { empty: true, reason: 'blocked' };
        }
        if (outcome.kind === 'http' && [401, 403, 429].includes(outcome.status)) {
          await guardrails.openBreaker();
          await cacheNegative(guardrails, link.postId!, 'blocked', INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
          return { empty: true, reason: 'blocked' };
        }
        if (outcome.kind === 'http' && outcome.status === 404) {
          await cacheNegative(guardrails, link.postId!, 'gone', INSTAGRAM_PREVIEW_CACHE_TTLS.gone);
          return { empty: true, reason: 'gone' };
        }
        if (outcome.kind === 'body' && outcome.status >= 200 && outcome.status < 300) {
          const parsed = parsePreview(outcome.body);
          if (!parsed.ok) {
            if (parsed.wall) {
              await recordLoginWall(guardrails, link.postId!);
            } else {
              await cacheNegative(guardrails, link.postId!, parsed.reason, INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
            }
            return { empty: true, reason: parsed.reason };
          }
          await guardrails.clearBreaker();
          await guardrails.setCache(link.postId!, { details: parsed.details }, INSTAGRAM_PREVIEW_CACHE_TTLS.positive);
          return { details: parsed.details };
        }
        if ((outcome.kind === 'http' && outcome.status >= 500) || outcome.kind === 'network-error') {
          attempt += 1;
          continue;
        }
        if (outcome.kind === 'throttled') return { empty: true, reason: 'throttled' };
        if (outcome.kind === 'daily-limit') return { empty: true, reason: 'daily_limit' };
        if (outcome.kind === 'allowance-unreadable') return { empty: true, reason: 'safety_unavailable' };
        if (outcome.kind === 'deadline') return outOfTime;
        if (outcome.kind === 'too-large') {
          await cacheNegative(guardrails, link.postId!, 'format_changed', INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
          return { empty: true, reason: 'format_changed' };
        }
        await cacheNegative(guardrails, link.postId!, 'unavailable', INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
        return { empty: true, reason: 'unavailable' };
      }
      await cacheNegative(guardrails, link.postId!, 'transient', INSTAGRAM_PREVIEW_CACHE_TTLS.transient);
      return { empty: true, reason: 'transient' };
    } catch (error) {
      console.warn(`[Instagram Preview Provider] unexpected read failure for post ${link.postId}:`, error);
      return { empty: true, reason: 'safety_unavailable' };
    }
  }

  return {
    name: 'instagram-preview',
    supports: (link) => link.platform === 'instagram' &&
      ['instagram-post', 'instagram-reel', 'instagram-video'].includes(link.kind),
    getDetails: read,
  };
}

export interface InstagramShareResolution {
  link: CanonicalSocialLink;
  resolution: LinkResolution;
}

export interface InstagramShareResolutionContext {
  userId?: string;
}

type ShareResolverDeps = Pick<
  ProviderDeps,
  'enabled' | 'getGuardrails' | 'hasDailyAllowance' | 'chargeDailyRequest' | 'fetcher' | 'sleep' | 'now'
>;

/**
 * Turns an Instagram `/share/…` link into the post it points at by following
 * same-host redirects until one names a post route, so `postId` is the real
 * shortcode rather than the share token. Bodies are never read. It shares the
 * reader's switch, breaker, daily allowance, cache and app-wide slot; its slot
 * is released when resolution ends so the following preview read reserves its
 * own. An unresolved link keeps the paste-the-caption fallback.
 */
export function createInstagramShareResolver(deps: ShareResolverDeps = {}) {
  const enabled = deps.enabled ?? defaultEnabled;
  const getGuardrails = deps.getGuardrails ?? getInstagramPreviewGuardrails;
  const hasDailyAllowance = deps.hasDailyAllowance ?? defaultHasDailyAllowance;
  const chargeDailyRequest = deps.chargeDailyRequest ?? defaultChargeDailyRequest;
  const fetcher = deps.fetcher ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;

  return async function resolveInstagramShareLink(
    link: CanonicalSocialLink,
    context: InstagramShareResolutionContext = {},
  ): Promise<InstagramShareResolution> {
    if (!link.needsResolution || link.platform !== 'instagram' || link.kind !== 'instagram-share') {
      return { link, resolution: { status: 'not-needed' } };
    }
    const unresolved = (error: LinkResolution['error']): InstagramShareResolution => (
      { link, resolution: { status: 'unresolved', error } }
    );
    if (!enabled()) return unresolved('disabled');
    const guardrails = getGuardrails();
    if (!guardrails) return unresolved('fetch-failed');
    const shareToken = shareTokenFrom(link);
    let heldSlotToken: string | undefined;
    const releaseSlot = async (): Promise<void> => {
      const token = heldSlotToken;
      heldSlotToken = undefined;
      if (!token) return;
      try {
        await guardrails.releaseRequestSlot(token);
      } catch (error) {
        console.warn('[Instagram Preview Provider] failed to release request slot:', error);
      }
    };

    try {
      if (shareToken) {
        const cached = await guardrails.getShareCache(shareToken);
        if (cached?.kind && cached.postId) {
          const cachedLink = shortcodeLink(link, cached.kind, cached.postId);
          if (cachedLink) return { link: cachedLink, resolution: { status: 'resolved' } };
        } else if (cached?.reason) {
          return unresolved('fetch-failed');
        }
      }
      if (await guardrails.isBreakerOpen()) return unresolved('fetch-failed');
      let current = allowedInstagramPageUrl(link.canonicalUrl);
      if (!current) return unresolved('invalid-redirect');
      const userId = context.userId;
      if (!userId) return unresolved('fetch-failed');
      if (allowanceDenial(await hasDailyAllowance(userId))) return unresolved('fetch-failed');

      const deadline = now() + SHARE_RESOLUTION_BUDGET_MS;
      const remainingMs = () => deadline - now();
      const slot = await reserveRequestSlot(guardrails, true, sleep, remainingMs);
      if (!slot) return unresolved('fetch-failed');
      heldSlotToken = slot;
      const fail = async (error: LinkResolution['error']): Promise<InstagramShareResolution> => {
        await releaseSlot();
        return unresolved(error);
      };
      if (remainingMs() <= 0) return fail('fetch-failed');
      const charged = await chargeDailyRequest(userId);
      if (allowanceDenial(charged)) return fail('fetch-failed');

      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const timeLeft = remainingMs();
        if (timeLeft <= 0) return fail('fetch-failed');
        let response: Response;
        try {
          response = await fetcher(current, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, timeLeft)),
            headers: REQUEST_HEADERS,
          });
        } catch {
          return fail('fetch-failed');
        }
        try {
          await response.body?.cancel();
        } catch {
          // The body is never read; failing to discard it changes nothing.
        }

        if (response.status === 429) {
          await guardrails.openBreaker();
          return fail('fetch-failed');
        }
        if (response.status < 300 || response.status >= 400) return fail('not-canonical');
        if (hop === MAX_REDIRECTS) return fail('hop-limit');
        const location = response.headers.get('location');
        if (!location) return fail('not-canonical');
        let next: URL | null;
        try {
          next = allowedInstagramPageUrl(new URL(location, current).toString());
        } catch {
          next = null;
        }
        if (!next) return fail('invalid-redirect');
        if (CHALLENGE_PATH.test(next.pathname)) {
          await guardrails.openBreaker();
          return fail('fetch-failed');
        }
        if (LOGIN_PATH.test(next.pathname)) {
          if (shareToken) await recordShareLoginWall(guardrails, shareToken);
          return fail('not-canonical');
        }

        const parsed = parseSocialLink(next.toString());
        if (!parsed.supported || parsed.link.platform !== 'instagram') return fail('not-canonical');
        if (parsed.link.kind === 'instagram-share') {
          current = next;
          continue;
        }
        if (shareToken && parsed.link.postId) {
          await guardrails.setShareCache(
            shareToken,
            { kind: parsed.link.kind, postId: parsed.link.postId },
            INSTAGRAM_PREVIEW_CACHE_TTLS.positive,
          );
        }
        await releaseSlot();
        return {
          link: { ...parsed.link, originalUrl: link.originalUrl },
          resolution: { status: 'resolved' },
        };
      }
      return fail('hop-limit');
    } catch (error) {
      await releaseSlot();
      console.warn('[Instagram Preview Provider] share link resolution failed:', error);
      return unresolved('fetch-failed');
    }
  };
}

export const resolveInstagramShareLink = createInstagramShareResolver();

/** Diagnostic helper: one bounded, uncached request; the route controls spacing and slots. */
export async function inspectInstagramPreview(
  rawUrl: string,
  fetcher: Fetcher = fetch,
): Promise<{ status: number | null; loginWall: boolean; parsed: boolean }> {
  const url = allowedInstagramPageUrl(rawUrl);
  if (!url) return { status: null, loginWall: false, parsed: false };
  try {
    const response = await fetcher(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: REQUEST_HEADERS,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location') ?? '';
      return { status: response.status, loginWall: /\/(?:accounts\/login|challenge)\b/i.test(location), parsed: false };
    }
    if (!response.ok) {
      let body = '';
      try {
        const read = await readBoundedBody(response);
        if (read !== 'too-large') body = read;
      } catch {
        body = '';
      }
      const pageText = visiblePageText(body);
      const loginWall = response.status === 401 ||
        LOGIN_TEXT_MARKER.test(pageText) || CHALLENGE_TEXT_MARKER.test(pageText);
      return { status: response.status, loginWall, parsed: false };
    }
    const body = await readBoundedBody(response);
    if (body === 'too-large') return { status: response.status, loginWall: false, parsed: false };
    const parsed = parsePreview(body);
    return {
      status: response.status,
      loginWall: !parsed.ok && parsed.wall !== null,
      parsed: parsed.ok,
    };
  } catch {
    return { status: null, loginWall: false, parsed: false };
  }
}

export const instagramPreviewProvider = createInstagramPreviewProvider();
export const INSTAGRAM_DIAGNOSTIC_POSTS = DEFAULT_TEST_POSTS;
