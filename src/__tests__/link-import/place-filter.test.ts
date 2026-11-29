import { filterSocialLinkEnrichedPlaces, filterSocialLinkExtractedPlaces, filterSocialLinkPlaces, isGoogleAreaResult, selectTikTokPhotoPlaces, selectTikTokPhotoPlaceForSlide } from '@/lib/link-import/place-filter'
import type { GeminiExtractedPlace, PipelinePlace } from '@/types/extraction-pipeline'

function place(overrides: Partial<GeminiExtractedPlace> = {}): GeminiExtractedPlace {
  return {
    name: 'Convent of Christ',
    kind: 'landmark',
    city: 'Tomar',
    country: 'Portugal',
    admin: 'Center of Portugal',
    description: null,
    tags: null,
    vibes: null,
    confidence: 0.9,
    price_level: null,
    best_time: null,
    activities: null,
    cuisine: null,
    amenities: null,
    practicalInfo: null,
    recommendedBy: null,
    ...overrides,
  }
}

function enrichedPlace(overrides: Partial<PipelinePlace> = {}): PipelinePlace {
  return {
    ...place(),
    coords: null,
    address: null,
    googlePlaceId: null,
    ...overrides,
  }
}

it('drops countries, cities, districts and area names before enrichment while keeping venue context', () => {
  const result = filterSocialLinkPlaces([
    place({ name: 'Portugal', kind: 'landmark', city: null, country: null, admin: null }),
    place({ name: 'Tomar', kind: 'city', city: 'Tomar' }),
    place({ name: 'Ajuda', kind: 'neighborhood', city: 'Lisbon' }),
    place({ name: 'Algarve', kind: 'district' as GeminiExtractedPlace['kind'], city: 'Faro' }),
    place({ name: 'Center of Portugal', kind: 'landmark', admin: 'Center of Portugal' }),
    place({ name: 'Convent of Christ', kind: 'landmark', city: 'Tomar', country: 'Portugal' }),
  ])

  expect(result.map((item) => item.name)).toEqual(['Convent of Christ'])
  expect(result[0]).toMatchObject({ city: 'Tomar', country: 'Portugal' })
})

it('orders the post venues tagged first, then extraction order, and ignores area rows', () => {
  const places = [
    { id: 'plc_country', name: 'Portugal', kind: 'city', city: null, admin: null, country: null },
    { id: 'plc_cafe', name: 'Manteigaria', kind: 'cafe', city: 'Lisbon', country: 'Portugal', admin: null },
    { id: 'plc_hotel', name: 'Hotel Aurora', kind: 'hotel', city: 'Lisbon', country: 'Portugal', admin: null },
  ]

  expect(selectTikTokPhotoPlaces(places, 'Hotel Aurora', ['Manteigaria', 'Hotel Aurora']).map((place) => place.id))
    .toEqual(['plc_hotel', 'plc_cafe'])
  expect(selectTikTokPhotoPlaces(places, null, ['Manteigaria', 'Hotel Aurora']).map((place) => place.id))
    .toEqual(['plc_cafe', 'plc_hotel'])
  expect(selectTikTokPhotoPlaces(places, null, []).map((place) => place.id))
    .toEqual(['plc_cafe', 'plc_hotel'])
  expect(selectTikTokPhotoPlaces(places, 'Portugal', []).map((place) => place.id))
    .toEqual(['plc_cafe', 'plc_hotel'])
})

it('matches each slide to the one known venue it depicts and falls back to the first', () => {
  const known = [
    { id: 'plc_hotel', name: 'Hotel Aurora' },
    { id: 'plc_cafe', name: 'Manteigaria' },
  ]

  expect(selectTikTokPhotoPlaceForSlide(known, ['Manteigaria'])?.id).toBe('plc_cafe')
  expect(selectTikTokPhotoPlaceForSlide(known, ['Hotel Aurora'])?.id).toBe('plc_hotel')
  expect(selectTikTokPhotoPlaceForSlide(known, ['Manteigaria, Lisbon'])?.id).toBe('plc_cafe')
  expect(selectTikTokPhotoPlaceForSlide(known, ['Manteigaria', 'Lisbon'])?.id).toBe('plc_cafe')
  expect(selectTikTokPhotoPlaceForSlide(known, ['Somewhere unrecognised'])?.id).toBe('plc_hotel')
  expect(selectTikTokPhotoPlaceForSlide(known, [])?.id).toBe('plc_hotel')
  expect(selectTikTokPhotoPlaceForSlide([], ['Manteigaria'])).toBeNull()
})

it('does not pick the first named place when a slide read lists several known places', () => {
  const known = [
    { id: 'plc_hotel', name: 'Hotel Aurora' },
    { id: 'plc_cafe', name: 'Manteigaria' },
  ]

  expect(selectTikTokPhotoPlaceForSlide(known, ['Manteigaria', 'Hotel Aurora'])?.id).toBe('plc_hotel')
})

it('drops Google locality and administrative results before duplicate matching', () => {
  expect(isGoogleAreaResult(['political', 'administrative_area_level_1'])).toBe(true)
  expect(isGoogleAreaResult(['political', 'locality'])).toBe(true)
  expect(isGoogleAreaResult(['lodging', 'point_of_interest', 'establishment'])).toBe(false)

  const result = filterSocialLinkEnrichedPlaces([
    enrichedPlace({ name: 'Algarve', googleTypes: ['political', 'administrative_area_level_1'] }),
    enrichedPlace({ name: 'Loulé Market', googleTypes: ['market', 'point_of_interest', 'establishment'] }),
  ])

  expect(result.map((item) => item.name)).toEqual(['Loulé Market'])
})

it('persists only the extraction entries whose enriched result stayed a venue', () => {
  const extracted = [
    place({ name: 'Alfama', kind: 'landmark' }),
    place({ name: 'Manteigaria', kind: 'cafe' }),
  ]
  const enriched = [
    enrichedPlace({ name: 'Alfama', googleTypes: ['political', 'neighborhood'] }),
    enrichedPlace({ name: 'Manteigaria', googleTypes: ['cafe', 'establishment'] }),
  ]

  expect(filterSocialLinkExtractedPlaces(extracted, enriched).map((item) => item.name)).toEqual(['Manteigaria'])
  expect(filterSocialLinkExtractedPlaces(
    [extracted[0]],
    [enriched[0]],
  )).toEqual([])
})

it('drops a generic-category tag that Google resolved to an area', () => {
  const result = filterSocialLinkEnrichedPlaces([
    enrichedPlace({ name: 'Ajuda', kind: 'landmark', googleTypes: ['political', 'sublocality'] }),
    enrichedPlace({ name: 'Convent of Christ', kind: 'landmark', googleTypes: ['establishment', 'point_of_interest'] }),
  ])

  expect(result.map((item) => item.name)).toEqual(['Convent of Christ'])
})

it('drops a name-only Google hit that could not classify the entry as a venue', () => {
  expect(filterSocialLinkEnrichedPlaces([
    enrichedPlace({ name: 'Alfama', googleNameOnly: true, googleTypes: [] }),
    enrichedPlace({ name: 'Manteigaria', googleNameOnly: true, googleTypes: ['cafe', 'establishment'] }),
  ]).map((item) => item.name)).toEqual(['Manteigaria'])

  expect(filterSocialLinkEnrichedPlaces([
    enrichedPlace({ name: 'Hotel Aurora', googleTypes: [] }),
  ]).map((item) => item.name)).toEqual(['Hotel Aurora'])

  expect(filterSocialLinkExtractedPlaces(
    [place({ name: 'Alfama', kind: 'landmark' }), place({ name: 'Manteigaria', kind: 'cafe' })],
    [
      enrichedPlace({ name: 'Alfama', googleNameOnly: true, googleTypes: undefined }),
      enrichedPlace({ name: 'Manteigaria', googleNameOnly: true, googleTypes: ['cafe'] }),
    ],
  ).map((item) => item.name)).toEqual(['Manteigaria'])
})
