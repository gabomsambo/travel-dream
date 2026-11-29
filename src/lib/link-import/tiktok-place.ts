import type { GeminiExtractionResult } from '@/types/extraction-pipeline'
import type { LinkDetails } from '@/types/link-import'

function taggedVenueKind(category: string | undefined): GeminiExtractionResult['places'][number]['kind'] | null {
  const value = category?.toLocaleLowerCase() ?? ''
  if (!value || /\b(place and address|address|district|region|country|city|neighbou?rhood|locality|province|state|area)\b/.test(value)) {
    return null
  }
  if (/hotel|accommodation|resort|hostel|inn|guest.?house/.test(value)) return 'hotel'
  if (/cafe|coffee|bakery/.test(value)) return 'cafe'
  if (/bar|pub|drink/.test(value)) return 'bar'
  if (/restaurant|food|dining/.test(value)) return 'restaurant'
  if (/garden|park/.test(value)) return 'park'
  if (/museum|gallery/.test(value)) return 'museum'
  if (/market/.test(value)) return 'market'
  if (/tour|experience/.test(value)) return 'experience'
  if (/attraction|landmark|monument|historic|temple|church|palace|castle|sight/.test(value)) return 'landmark'
  return null
}

/** Add TikTok's tagged POI to extraction even when Gemini misses the metadata. */
export function withTikTokTaggedPlace(
  extraction: GeminiExtractionResult | undefined,
  details: LinkDetails | undefined,
): GeminiExtractionResult | undefined {
  const name = details?.placeName?.trim()
  const kind = taggedVenueKind(details?.placeCategory)
  if (!extraction || !name || !kind) return extraction

  const existingIndex = extraction.places.findIndex(
    (place) => place.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
  )
  if (existingIndex >= 0) {
    const places = [...extraction.places]
    const existing = places[existingIndex]
    const replacingArea = AREA_KINDS.has(existing.kind)
    const taggedAddress = details?.placeAddress
    places[existingIndex] = {
      ...existing,
      kind: replacingArea ? kind : existing.kind,
      address: taggedAddress ?? existing.address,
      ...(replacingArea || taggedAddress ? { city: null } : {}),
    }
    return { ...extraction, places }
  }

  return {
    ...extraction,
    places: [...extraction.places, {
      name,
      kind,
      address: details?.placeAddress ?? null,
      // TikTok's placeCity is often a municipality. Let the tagged address
      // resolve the venue's actual city through Google Places instead.
      city: null,
      country: null,
      admin: null,
      description: null,
      tags: null,
      vibes: null,
      confidence: 1,
      price_level: null,
      best_time: null,
      activities: null,
      cuisine: null,
      amenities: null,
      practicalInfo: null,
      recommendedBy: null,
    }],
  }
}

const AREA_KINDS = new Set([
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
