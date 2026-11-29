import { isCountryName } from '@/lib/link-import/country-names';
import type { GeminiExtractedPlace, PipelinePlace } from '@/types/extraction-pipeline';

export const AREA_KINDS = new Set([
  'city',
  'neighborhood',
  'district',
  'region',
  'county',
  'province',
  'state',
  'country',
  'locality',
  'administrative_area',
]);
const GOOGLE_AREA_TYPES = new Set([
  'country',
  'locality',
  'postal_town',
  'postal_code',
  'neighborhood',
  'sublocality',
  'sublocality_level_1',
  'sublocality_level_2',
  'administrative_area_level_1',
  'administrative_area_level_2',
  'administrative_area_level_3',
  'administrative_area_level_4',
  'administrative_area_level_5',
  'colloquial_area',
]);
const GOOGLE_VENUE_TYPES = new Set([
  'establishment',
  'point_of_interest',
  'premise',
  'subpremise',
  'restaurant',
  'cafe',
  'bar',
  'lodging',
  'tourist_attraction',
  'museum',
  'park',
  'store',
  'shopping_mall',
  'natural_feature',
  'place_of_worship',
  'art_gallery',
]);

export function normalizedLocation(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function isSpecificSocialLinkPlace(place: {
  name: string;
  kind?: string | null;
  city?: string | null;
  admin?: string | null;
  country?: string | null;
}): boolean {
  const name = place.name.trim();
  if (!name || isCountryName(name) || (place.kind && AREA_KINDS.has(place.kind.toLowerCase()))) return false;
  const key = normalizedLocation(name);
  return ![place.city, place.admin, place.country]
    .filter((value): value is string => Boolean(value?.trim()))
    .some((value) => key === normalizedLocation(value));
}

/**
 * The post's known venues, specific ones only, tagged place first and then the
 * post's extraction order. The first entry is the slide fallback.
 */
export function selectTikTokPhotoPlaces<T extends {
  id: string;
  name: string;
  kind?: string | null;
  city?: string | null;
  admin?: string | null;
  country?: string | null;
}>(places: T[], taggedPlaceName: string | null | undefined, extractedNames: string[]): T[] {
  const candidates = places.filter(isSpecificSocialLinkPlace);
  if (candidates.length === 0) return [];
  const ordered: T[] = [];
  const add = (place: T | undefined) => {
    if (place && !ordered.includes(place)) ordered.push(place);
  };
  const taggedKey = taggedPlaceName ? normalizedLocation(taggedPlaceName) : '';
  if (taggedKey) add(candidates.find((place) => normalizedLocation(place.name) === taggedKey));
  for (const name of extractedNames) {
    const key = normalizedLocation(name);
    if (key) add(candidates.find((place) => normalizedLocation(place.name) === key));
  }
  for (const place of candidates) add(place);
  return ordered;
}

function slideNameKeys(name: string): Set<string> {
  const keys = new Set<string>();
  const add = (value: string) => {
    const key = normalizedLocation(value);
    if (key) keys.add(key);
  };
  add(name);
  const comma = name.indexOf(',');
  if (comma > 0) add(name.slice(0, comma));
  return keys;
}

/**
 * The one known place a carousel slide depicts, by the slide's own read. An
 * ambiguous or unmatched slide falls back to the post's first known place
 * (tagged, else the post's main place).
 */
export function selectTikTokPhotoPlaceForSlide<T extends { name: string }>(
  knownPlaces: T[],
  extractedNames: string[],
): T | null {
  if (knownPlaces.length === 0) return null;
  const matches: T[] = [];
  for (const name of extractedNames) {
    const keys = slideNameKeys(name);
    const match = knownPlaces.find((place) => keys.has(normalizedLocation(place.name)));
    if (match && !matches.includes(match)) matches.push(match);
  }
  return matches.length === 1 ? matches[0] : knownPlaces[0];
}

/** Filter extraction-only geography before it can reach Google or place deduplication. */
export function filterSocialLinkPlaces(places: GeminiExtractedPlace[]): GeminiExtractedPlace[] {
  return places.filter(isSpecificSocialLinkPlace);
}

/** A Google result that is only an administrative/locality record is not a place to save from a social post. */
export function isGoogleAreaResult(types: string[] | undefined): boolean {
  if (!types?.length) return false;
  const hasAreaType = types.some((type) => GOOGLE_AREA_TYPES.has(type));
  const hasVenueType = types.some((type) => GOOGLE_VENUE_TYPES.has(type));
  return hasAreaType && !hasVenueType;
}

function isUnverifiedNameOnlyPlace(place: { googleTypes?: string[]; googleNameOnly?: boolean }): boolean {
  return Boolean(place.googleNameOnly && !place.googleTypes?.length);
}

export function filterSocialLinkEnrichedPlaces(places: PipelinePlace[]): PipelinePlace[] {
  return places.filter((place) => !isGoogleAreaResult(place.googleTypes) && !isUnverifiedNameOnlyPlace(place));
}

/**
 * Keep the extraction entries whose Google result was not an area, so the
 * cached pre-filter list cannot outlive the places it failed to become.
 */
export function filterSocialLinkExtractedPlaces(
  extracted: GeminiExtractedPlace[],
  enriched: PipelinePlace[],
): GeminiExtractedPlace[] {
  return extracted.filter((_, index) => {
    const place = enriched[index];
    return !isGoogleAreaResult(place?.googleTypes) && !isUnverifiedNameOnlyPlace(place ?? {});
  });
}
