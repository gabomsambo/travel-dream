import { withTikTokTaggedPlace } from '@/lib/link-import/tiktok-place'
import type { GeminiExtractionResult } from '@/types/extraction-pipeline'

const emptyExtraction: GeminiExtractionResult = {
  places: [],
  imageContext: null,
  rawResponse: '{}',
  extractionTimeMs: 1,
}

it('preserves a TikTok tagged hotel even when the text extractor misses it', () => {
  const result = withTikTokTaggedPlace(emptyExtraction, {
    placeName: 'Hyatt Vivid Grand Island resort hotel',
    placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    placeCategory: 'Accommodation',
    placeCity: 'Cancún',
  })

  expect(result?.places).toHaveLength(1)
  expect(result?.places[0]).toMatchObject({
    name: 'Hyatt Vivid Grand Island resort hotel',
    kind: 'hotel',
    city: null,
    address: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    description: null,
    confidence: 1,
  })
})

it('does not add a duplicate when extraction already found the tagged place', () => {
  const extraction = {
    ...emptyExtraction,
    places: [{
      name: 'Hyatt Vivid Grand Island resort hotel', kind: 'hotel' as const, city: 'Cancún', country: null,
      admin: null, description: null, tags: null, vibes: null, confidence: 0.8, price_level: null,
      best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
    }],
  }
  expect(withTikTokTaggedPlace(extraction, { placeName: 'Hyatt Vivid Grand Island resort hotel' })?.places).toHaveLength(1)
})

it('keeps the located row when the tag-style extraction row comes first', () => {
  const extraction = {
    ...emptyExtraction,
    places: [
      {
        name: 'Hyatt Vivid Grand Island resort hotel', kind: 'hotel' as const, city: null, country: null,
        admin: null, description: null, tags: null, vibes: null, confidence: 0.8, price_level: null,
        best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
      },
      {
        name: 'Hyatt Vivid Grand Island', kind: 'hotel' as const, city: 'Cancún', country: 'Mexico',
        admin: null, description: null, tags: null, vibes: null, confidence: 0.9, price_level: null,
        best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
      },
    ],
  }
  const result = withTikTokTaggedPlace(extraction, {
    placeName: 'Hyatt Vivid Grand Island resort hotel',
    placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    placeCategory: 'Accommodation',
  })

  expect(result?.places).toHaveLength(1)
  expect(result?.places[0]).toMatchObject({
    name: 'Hyatt Vivid Grand Island',
    kind: 'hotel',
    city: 'Cancún',
    address: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
  })
})

it('keeps the located row when the tag-style extraction row comes last', () => {
  const extraction = {
    ...emptyExtraction,
    places: [
      {
        name: 'Hyatt Vivid Grand Island', kind: 'hotel' as const, city: 'Cancún', country: 'Mexico',
        admin: null, description: null, tags: null, vibes: null, confidence: 0.9, price_level: null,
        best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
      },
      {
        name: 'Hyatt Vivid Grand Island resort hotel', kind: 'hotel' as const, city: null, country: null,
        admin: null, description: null, tags: null, vibes: null, confidence: 0.8, price_level: null,
        best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
      },
    ],
  }
  const result = withTikTokTaggedPlace(extraction, {
    placeName: 'Hyatt Vivid Grand Island resort hotel',
    placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    placeCategory: 'Accommodation',
  })

  expect(result?.places).toHaveLength(1)
  expect(result?.places[0]).toMatchObject({
    name: 'Hyatt Vivid Grand Island',
    kind: 'hotel',
    city: 'Cancún',
    address: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
  })
})

it('adds a tagged place as a landmark when its category is not a known venue type', () => {
  const result = withTikTokTaggedPlace(emptyExtraction, {
    placeName: 'Praia da Marinha',
    placeAddress: 'Carvoeiro, Portugal',
    placeCategory: 'Beach',
  })

  expect(result?.places).toHaveLength(1)
  expect(result?.places[0]).toMatchObject({
    name: 'Praia da Marinha',
    kind: 'landmark',
    address: 'Carvoeiro, Portugal',
    city: null,
  })
})

it('adds a tagged place as a landmark when TikTok provides no category', () => {
  const result = withTikTokTaggedPlace(emptyExtraction, {
    placeName: 'Praia da Marinha',
    placeAddress: 'Carvoeiro, Portugal',
  })

  expect(result?.places).toHaveLength(1)
  expect(result?.places[0]).toMatchObject({ name: 'Praia da Marinha', kind: 'landmark' })
})

it('classifies a dining tag as a restaurant, not a hotel', () => {
  for (const placeCategory of ['Dining', 'Dinner', 'Restaurant']) {
    const result = withTikTokTaggedPlace(emptyExtraction, {
      placeName: 'The Old Kitchen',
      placeAddress: 'Lisbon, Portugal',
      placeCategory,
    })
    expect(result?.places[0]).toMatchObject({ kind: 'restaurant' })
  }
})

it('classifies an inn tag as a hotel', () => {
  const result = withTikTokTaggedPlace(emptyExtraction, {
    placeName: 'The Harbour Inn',
    placeAddress: 'Porto, Portugal',
    placeCategory: 'Inn',
  })

  expect(result?.places[0]).toMatchObject({ kind: 'hotel' })
})

it('keeps a generic-category venue and attaches its street address', () => {
  const result = withTikTokTaggedPlace(emptyExtraction, {
    placeName: 'Hyatt Vivid Grand Island resort hotel',
    placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    placeCategory: 'Place and Address',
  })
  expect(result?.places).toHaveLength(1)
  expect(result?.places[0]).toMatchObject({
    name: 'Hyatt Vivid Grand Island resort hotel',
    kind: 'landmark',
    address: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    city: null,
  })
})

it('does not force-add a TikTok area category tag', () => {
  const result = withTikTokTaggedPlace(emptyExtraction, {
    placeName: 'Ajuda',
    placeAddress: 'Ajuda, Lisbon, Portugal',
    placeCategory: 'District',
  })
  expect(result?.places).toEqual([])
})

it('adds an address to an extracted area when TikTok identifies a real venue', () => {
  const extraction = {
    ...emptyExtraction,
    places: [{
      name: 'Hyatt Vivid Grand Island resort hotel', kind: 'neighborhood' as const, city: 'Benito Juárez', country: null,
      admin: null, description: null, tags: null, vibes: null, confidence: 0.8, price_level: null,
      best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
    }],
  }
  const result = withTikTokTaggedPlace(extraction, {
    placeName: 'Hyatt Vivid Grand Island resort hotel',
    placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    placeCategory: 'Accommodation',
    placeCity: 'Benito Juárez',
  })
  expect(result?.places[0]).toMatchObject({
    kind: 'hotel',
    address: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    city: null,
  })
})

it('clears an extracted hotel district city when TikTok tags an address', () => {
  const extraction = {
    ...emptyExtraction,
    places: [{
      name: 'Hyatt Vivid Grand Island resort hotel', kind: 'hotel' as const, city: 'Benito Juárez', country: null,
      admin: null, description: null, tags: null, vibes: null, confidence: 0.8, price_level: null,
      best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
    }],
  }
  const result = withTikTokTaggedPlace(extraction, {
    placeName: 'Hyatt Vivid Grand Island resort hotel',
    placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    placeCategory: 'Accommodation',
  })
  expect(result?.places[0]).toMatchObject({
    kind: 'hotel',
    address: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    city: null,
  })
})


it('keeps similarly named venues separate when the tagged address is in another city', () => {
  const extraction = {
    ...emptyExtraction,
    places: [{
      name: 'Hyatt Vivid Grand Island', kind: 'hotel' as const, city: 'Mexico City', country: 'Mexico',
      admin: null, description: null, tags: null, vibes: null, confidence: 0.9, price_level: null,
      best_time: null, activities: null, cuisine: null, amenities: null, practicalInfo: null, recommendedBy: null,
      address: null,
    }],
  }
  const result = withTikTokTaggedPlace(extraction, {
    placeName: 'Hyatt Vivid Grand Island resort hotel',
    placeAddress: 'Blvd. Kukulcan Km.16.5, Cancún, Q.R., Mexico',
    placeCategory: 'Accommodation',
  })

  expect(result?.places).toHaveLength(2)
  expect(result?.places[0].city).toBe('Mexico City')
  expect(result?.places[1].name).toBe('Hyatt Vivid Grand Island resort hotel')
})
