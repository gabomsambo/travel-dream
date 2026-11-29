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

export function selectTikTokPhotoPlace<T extends {
  id: string;
  name: string;
  kind?: string | null;
  city?: string | null;
  admin?: string | null;
  country?: string | null;
}>(places: T[], taggedPlaceName: string | null | undefined, extractedNames: string[]): T | null {
  const candidates = places.filter(isSpecificSocialLinkPlace);
  if (candidates.length === 0) return null;
  const taggedKey = taggedPlaceName ? normalizedLocation(taggedPlaceName) : '';
  if (taggedKey) {
    const tagged = candidates.find((place) => normalizedLocation(place.name) === taggedKey);
    if (tagged) return tagged;
  }
  for (const name of extractedNames) {
    const key = normalizedLocation(name);
    if (!key) continue;
    const extracted = candidates.find((place) => normalizedLocation(place.name) === key);
    if (extracted) return extracted;
  }
  return candidates[0];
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

export function filterSocialLinkEnrichedPlaces(places: PipelinePlace[]): PipelinePlace[] {
  return places.filter((place) => !isGoogleAreaResult(place.googleTypes));
}
