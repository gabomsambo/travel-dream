import type { GeminiExtractionResult } from '@/types/extraction-pipeline'
import type { LinkDetails } from '@/types/link-import'

/** Add TikTok's tagged POI to extraction even when Gemini misses the metadata. */
export function withTikTokTaggedPlace(
  extraction: GeminiExtractionResult | undefined,
  details: LinkDetails | undefined,
): GeminiExtractionResult | undefined {
  const name = details?.placeName?.trim()
  if (!extraction || !name || extraction.places.some((place) => place.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
    return extraction
  }
  const category = details?.placeCategory?.toLocaleLowerCase() ?? ''
  const kind = category.includes('accommodation') || category.includes('hotel') ? 'hotel'
    : category.includes('restaurant') ? 'restaurant'
      : category.includes('cafe') ? 'cafe'
        : category.includes('park') || category.includes('garden') ? 'park'
          : 'landmark'
  return {
    ...extraction,
    places: [...extraction.places, {
      name,
      kind,
      city: details?.placeCity ?? null,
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
