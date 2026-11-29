import { randomUUID } from 'node:crypto';
import { parseAddressComponents } from '@/lib/address-parser';
import { GOOGLE_PLACES_LANGUAGE } from '@/lib/city-names';
import { usablePin } from '@/lib/place-coords';
import { cacheKey, getOrLoadCachedJson } from '@/lib/redis-json-cache';
import { reserveSpend, SpendLimitError } from '@/lib/spend-guard';
import type { GeminiExtractedPlace, PipelinePlace } from '@/types/extraction-pipeline';

// ─── Internal Types ───────────────────────────────────────────────────────────

interface GoogleEnrichmentResult {
  googlePlaceId: string;
  coords: { lat: number; lon: number } | null;
  address: string;
  city?: string;
  country?: string;
  admin?: string;
  types?: string[];
}

interface AddressComponent {
  long_name: string;
  short_name: string;
  types: string[];
}

export interface EnrichOptions {
  /** Look up a name with no location context so Google can classify it. */
  allowNameOnly?: boolean;
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** Places enriched at once. Small on purpose: this multiplies with the number of
 *  screenshots a run processes in parallel and with the number of parallel runs. */
const ENRICH_CONCURRENCY = Number(process.env.MASS_UPLOAD_ENRICH_CONCURRENCY ?? 3);
/** Pacing between calls issued by one enrichment lane. */
const RATE_LIMIT_MS = Number(process.env.MASS_UPLOAD_ENRICH_PACING_MS ?? 200);
/** Retries for a transient Google failure before giving up on the screenshot. */
const TRANSIENT_RETRIES = 2;
const REQUEST_TIMEOUT_MS = Number(process.env.MASS_UPLOAD_ENRICH_TIMEOUT_MS ?? 10_000);

/** Google statuses that mean "asked correctly, nothing matched". */
const DEFINITIVE_EMPTY_STATUSES = new Set(['ZERO_RESULTS', 'NOT_FOUND']);
/** Google statuses that mean "try again later" — never a verdict about the place. */
const TRANSIENT_STATUSES = new Set(['OVER_QUERY_LIMIT', 'UNKNOWN_ERROR', 'RESOURCE_EXHAUSTED']);

/**
 * Google could not answer — the call failed rather than reporting "no match".
 * Callers must treat this as an interrupted run, not as a place without coords:
 * silently degrading here is what produced plausible-looking but wrong records.
 */
export class GooglePlacesUnavailableError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
    this.name = 'GooglePlacesUnavailableError';
  }
}

// ─── Service Class ────────────────────────────────────────────────────────────

/**
 * Keyed by name|city|country|address and holding the in-flight promise, so
 * parallel lanes asking for the same place share one lookup instead of racing.
 */
type LookupCache = Map<string, Promise<GoogleEnrichmentResult | null>>;

export class GooglePlacesEnrichmentService {
  private apiKey: string;

  constructor(config?: { apiKey?: string }) {
    const apiKey = config?.apiKey || process.env.GOOGLE_PLACES_API_KEY;
    if (!apiKey) {
      throw new Error('GOOGLE_PLACES_API_KEY is required');
    }
    this.apiKey = apiKey;
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Enrich a source's places. Runs `ENRICH_CONCURRENCY` lookups at a time and
   * preserves input order. Throws `GooglePlacesUnavailableError` if Google itself
   * is unavailable, so the caller can retry the source instead of persisting
   * half-enriched places.
   */
  async enrichPlaces(
    places: GeminiExtractedPlace[],
    userId = 'system:places-enrichment',
    signal?: AbortSignal,
    options: EnrichOptions = {}
  ): Promise<PipelinePlace[]> {
    // Local to this call: the service is a module-level singleton and several
    // screenshots enrich concurrently, so shared cache state would let one
    // screenshot drop another's in-flight lookups and pay Google twice.
    const cache: LookupCache = new Map();
    const enriched: PipelinePlace[] = new Array(places.length);
    let cursor = 0;

    const lane = async (): Promise<void> => {
      while (cursor < places.length) {
        const index = cursor++;
        signal?.throwIfAborted();
        enriched[index] = await this.enrichOne(places[index], cache, userId, signal, options);
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(ENRICH_CONCURRENCY, places.length) }, () => lane())
    );

    return enriched;
  }

  // ── Private Methods ─────────────────────────────────────────────────────────

  private async enrichOne(
    place: GeminiExtractedPlace,
    cache: LookupCache,
    userId: string,
    signal?: AbortSignal,
    options: EnrichOptions = {}
  ): Promise<PipelinePlace> {
    const base: PipelinePlace = {
      ...place,
      coords: null,
      address: place.address ?? null,
      googlePlaceId: null,
    };

    // Skip conditions — from test script + implementation plan
    if (!place.name || (!options.allowNameOnly && !place.city && !place.country && !place.address)) {
      return base;
    }
    if (place.confidence < 0.3) return base;
    if (place.kind === 'tip') return base;

    const cacheKey = this.buildCacheKey(place.name, place.city, place.country, place.address);
    let lookup = cache.get(cacheKey);
    if (!lookup) {
      lookup = this.lookup(place, userId, signal);
      cache.set(cacheKey, lookup);
      // A failed lookup must not be remembered as an answer.
      const pending = lookup;
      pending.catch(() => {
        if (cache.get(cacheKey) === pending) cache.delete(cacheKey);
      });
    }

    // A transient Google outage propagates: the screenshot is retried later
    // rather than stored as a place Google never actually confirmed.
    const nameOnly = Boolean(options.allowNameOnly) && !place.city && !place.country && !place.address;
    return this.applyEnrichment(base, await lookup, nameOnly);
  }

  private async lookup(
    place: GeminiExtractedPlace,
    userId: string,
    signal?: AbortSignal
  ): Promise<GoogleEnrichmentResult | null> {
    const queryKey = this.buildCacheKey(place.name, place.city, place.country, place.address);
    const cached = await getOrLoadCachedJson<{ value: GoogleEnrichmentResult | null }>(
      cacheKey('places-query:v2', queryKey),
      60 * 60 * 12,
      async () => {
        const sessionToken = randomUUID();
        const placeId = await this.autocomplete(place, sessionToken, userId, signal);
        return { value: placeId ? await this.getDetails(placeId, sessionToken, userId, signal) : null };
      },
    );
    return cached.value;
  }

  private async autocomplete(
    place: GeminiExtractedPlace,
    sessionToken: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const queryParts = place.address
      ? [place.name, place.address]
      : [place.name, place.city, place.country].filter((part): part is string => Boolean(part));
    const query = queryParts.join(', ');

    const url = new URL('https://maps.googleapis.com/maps/api/place/autocomplete/json');
    url.searchParams.set('input', query);
    url.searchParams.set('key', this.apiKey);
    url.searchParams.set('types', 'establishment|geocode');
    // English locality names, matching the Add Place picker and details route.
    url.searchParams.set('language', GOOGLE_PLACES_LANGUAGE);
    // Bills the paired details call inside the same session instead of alone.
    url.searchParams.set('sessiontoken', sessionToken);

    const data = await this.callGoogle<{ predictions?: Array<{ place_id: string }> }>(
      url,
      'autocomplete',
      'places-autocomplete',
      userId,
      signal,
    );
    if (!data) return null;

    return data.predictions?.[0]?.place_id ?? null;
  }

  private async getDetails(
    placeId: string,
    sessionToken: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<GoogleEnrichmentResult | null> {
    const cached = await getOrLoadCachedJson<{ value: GoogleEnrichmentResult | null }>(
      cacheKey('places-details:v2', placeId),
      60 * 60 * 24 * 7,
      async () => ({ value: await this.fetchDetails(placeId, sessionToken, userId, signal) }),
    );
    return cached.value;
  }

  private async fetchDetails(
    placeId: string,
    sessionToken: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<GoogleEnrichmentResult | null> {
    const url = new URL('https://maps.googleapis.com/maps/api/place/details/json');
    url.searchParams.set('place_id', placeId);
    url.searchParams.set('key', this.apiKey);
    url.searchParams.set(
      'fields',
      'place_id,name,formatted_address,geometry,address_components,opening_hours,type'
    );
    url.searchParams.set('language', GOOGLE_PLACES_LANGUAGE);
    url.searchParams.set('sessiontoken', sessionToken);

    const data = await this.callGoogle<{
      result?: {
        place_id: string;
        formatted_address?: string;
        geometry?: { location: { lat: number; lng: number } };
        address_components?: AddressComponent[];
        types?: string[];
      };
    }>(url, 'details', 'places-details', userId, signal);

    if (!data?.result) return null;

    const r = data.result;

    const parsed = r.address_components
      ? parseAddressComponents(r.address_components, r.formatted_address)
      : null;

    return {
      googlePlaceId: r.place_id,
      // Google returns { lat, lng } but PipelinePlace uses { lat, lon }.
      // No geometry used to become {lat: 0, lon: 0}, a pin in the Gulf of Guinea.
      coords: usablePin(
        r.geometry?.location
          ? { lat: r.geometry.location.lat, lon: r.geometry.location.lng }
          : null
      ),
      address: r.formatted_address || '',
      types: r.types ?? [],
      city: parsed?.city ?? undefined,
      country: parsed?.country ?? undefined,
      admin: parsed?.admin ?? undefined,
    };
  }

  /**
   * One Google call with explicit failure handling.
   *
   * Returns the payload on success, `null` when Google definitively reports no
   * match, and throws `GooglePlacesUnavailableError` when the call itself failed
   * (non-2xx, unparseable body, quota, timeout). The old code read `res.json()`
   * without checking `res.ok`, so an error page or a quota rejection looked
   * exactly like "this place does not exist".
   */
  private async callGoogle<T extends object>(
    url: URL,
    label: string,
    provider: 'places-autocomplete' | 'places-details',
    userId: string,
    signal?: AbortSignal
  ): Promise<(T & { status?: string }) | null> {
    let lastError: string = 'unknown error';

    for (let attempt = 0; attempt <= TRANSIENT_RETRIES; attempt++) {
      signal?.throwIfAborted();
      if (attempt > 0) await this.sleep(500 * 2 ** (attempt - 1));
      await this.sleep(RATE_LIMIT_MS);

      let res: Response;
      try {
        await reserveSpend(provider, userId);
        res = await fetch(url.toString(), {
          signal: AbortSignal.any(
            [signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)].filter((s): s is AbortSignal => Boolean(s))
          ),
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err instanceof SpendLimitError) throw err;
        lastError = `network error: ${err instanceof Error ? err.message : String(err)}`;
        continue;
      }

      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        // 4xx other than 429 will not get better by retrying.
        if (res.status !== 429 && res.status < 500) break;
        continue;
      }

      let data: (T & { status?: string }) | null = null;
      try {
        data = (await res.json()) as T & { status?: string };
      } catch (err) {
        lastError = `unparseable response: ${err instanceof Error ? err.message : String(err)}`;
        continue;
      }

      const status = data?.status;
      if (!status || status === 'OK') return data;
      if (DEFINITIVE_EMPTY_STATUSES.has(status)) return null;
      if (TRANSIENT_STATUSES.has(status)) {
        lastError = `Google status ${status}`;
        continue;
      }
      // REQUEST_DENIED / INVALID_REQUEST — misconfiguration, not a missing place.
      lastError = `Google status ${status}`;
      break;
    }

    throw new GooglePlacesUnavailableError(
      `Google Places unavailable for ${label}: ${lastError}`,
      lastError
    );
  }

  private applyEnrichment(
    base: PipelinePlace,
    result: GoogleEnrichmentResult | null,
    nameOnly = false
  ): PipelinePlace {
    if (!result) {
      if (nameOnly) {
        base.googleTypes = [];
        base.googleNameOnly = true;
      }
      return base;
    }

    if (nameOnly) {
      base.googleTypes = result.types ?? [];
      base.googleNameOnly = true;
      return base;
    }

    base.coords = result.coords;
    base.address = result.address;
    base.googlePlaceId = result.googlePlaceId;
    if (result.types && result.types.length > 0) base.googleTypes = result.types;

    // Backfill only — NEVER overwrite non-null Gemini values
    if (!base.city && result.city) base.city = result.city;
    if (!base.country && result.country) base.country = result.country;
    if (!base.admin && result.admin) base.admin = result.admin;

    return base;
  }

  private buildCacheKey(
    name: string,
    city: string | null,
    country: string | null,
    address?: string | null
  ): string {
    return `${name}|${city || ''}|${country || ''}|${address || ''}`.toLowerCase();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

// ─── Singleton (lazy to avoid build-time env var errors) ─────────────────────

let _googlePlacesInstance: GooglePlacesEnrichmentService | null = null;
export function getGooglePlacesEnrichmentService() {
  if (!_googlePlacesInstance) _googlePlacesInstance = new GooglePlacesEnrichmentService();
  return _googlePlacesInstance;
}
