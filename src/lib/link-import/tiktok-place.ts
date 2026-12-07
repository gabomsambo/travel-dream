import type { GeminiExtractionResult } from '@/types/extraction-pipeline'
import type { LinkDetails } from '@/types/link-import'
import { AREA_KINDS, normalizedLocation } from '@/lib/link-import/place-filter'

function taggedVenueKind(category: string | undefined): GeminiExtractionResult['places'][number]['kind'] | null {
  const value = category?.toLocaleLowerCase() ?? ''
  if (/\b(district|region|country|city|neighbou?rhood|locality|province|state|area)\b/.test(value)) {
    return null
  }
  if (/\binn\b|hotel|accommodation|resort|hostel|guest.?house/.test(value)) return 'hotel'
  if (/cafe|coffee|bakery/.test(value)) return 'cafe'
  if (/bar|pub|drink/.test(value)) return 'bar'
  if (/restaurant|food|dining|dinner/.test(value)) return 'restaurant'
  if (/garden|park/.test(value)) return 'park'
  if (/museum|gallery/.test(value)) return 'museum'
  if (/market/.test(value)) return 'market'
  if (/tour|experience/.test(value)) return 'experience'
  if (/attraction|landmark|monument|historic|temple|church|palace|castle|sight/.test(value)) return 'landmark'
  return 'landmark'
}

const GENERIC_VENUE_SUFFIXES = ['resort hotel', 'hotel resort', 'accommodation', 'resort', 'hotel']

function stripGenericVenueSuffix(name: string): string {
  const trimmed = name.trim().toLocaleLowerCase()
  return GENERIC_VENUE_SUFFIXES.reduce((value, suffix) =>
    value.replace(new RegExp(`\\s+${suffix.replace(' ', '\\s+')}\\s*$`, 'i'), ''), trimmed)
}

function venueNameKey(name: string): string {
  return normalizedLocation(stripGenericVenueSuffix(name))
}

function taggedPlacePriority(place: Pick<GeminiExtractionResult['places'][number], 'name' | 'city'>): number {
  const hasCity = Boolean(place.city?.trim())
  const hasGenericName = stripGenericVenueSuffix(place.name) !== place.name.trim().toLocaleLowerCase()
  return (hasCity ? 2 : 0) + (hasGenericName ? 0 : 1)
}

function addressAgreesWithPlace(
  taggedAddress: string | null | undefined,
  place: { address?: string | null; city?: string | null; admin?: string | null; country?: string | null },
): boolean {
  if (!taggedAddress?.trim()) return false
  const taggedKey = normalizedLocation(taggedAddress)
  const placeAddress = normalizedLocation(place.address ?? '')
  if (placeAddress && (taggedKey.includes(placeAddress) || placeAddress.includes(taggedKey))) return true
  return [place.city, place.admin]
    .filter((value): value is string => Boolean(value?.trim()))
    .some((value) => {
      const key = normalizedLocation(value)
      return key.length >= 4 && taggedKey.includes(key)
    })
}

export function matchesTikTokTaggedPlace(
  place: Pick<GeminiExtractionResult['places'][number], 'name' | 'address' | 'city' | 'admin' | 'country'>,
  taggedName: string,
  taggedAddress: string | null | undefined,
): boolean {
  if (place.name.trim().toLocaleLowerCase() === taggedName.trim().toLocaleLowerCase()) return true
  const key = venueNameKey(taggedName)
  return Boolean(key && key === venueNameKey(place.name) && addressAgreesWithPlace(taggedAddress, place))
}

/** Add TikTok's tagged POI to extraction even when Gemini misses the metadata. */
export function withTikTokTaggedPlace(
  extraction: GeminiExtractionResult | undefined,
  details: LinkDetails | undefined,
): GeminiExtractionResult | undefined {
  const name = details?.placeName?.trim()
  const kind = taggedVenueKind(details?.placeCategory)
  if (!extraction || !name || !kind) return extraction
  const taggedAddress = details?.placeAddress

  const matchingIndexes = extraction.places
    .map((place, index) => matchesTikTokTaggedPlace(place, name, taggedAddress) ? index : -1)
    .filter((index) => index >= 0)
  const existingIndex = matchingIndexes.length > 0
    ? matchingIndexes.reduce((best, index) =>
        taggedPlacePriority(extraction.places[index]) > taggedPlacePriority(extraction.places[best]) ? index : best)
    : undefined
  if (existingIndex !== undefined) {
    const places = [...extraction.places]
    const existing = places[existingIndex]
    const replacingArea = AREA_KINDS.has(existing.kind)
    const cityAgrees = addressAgreesWithPlace(taggedAddress, { city: existing.city })
    places[existingIndex] = {
      ...existing,
      kind: replacingArea ? kind : existing.kind,
      address: taggedAddress ?? existing.address,
      ...(replacingArea || (taggedAddress && existing.city && !cityAgrees) ? { city: null } : {}),
    }
    const duplicateIndexes = new Set(matchingIndexes.filter((index) => index !== existingIndex))
    return { ...extraction, places: places.filter((_, index) => !duplicateIndexes.has(index)) }
  }

  return {
    ...extraction,
    places: [...extraction.places, {
      name,
      kind,
      address: taggedAddress ?? null,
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
