import { GET, DELETE, OPTIONS } from '../route'
import { NextRequest } from 'next/server'

// Mock auth (next-auth uses ESM imports that Jest can't parse)
jest.mock('next-auth')
jest.mock('@/lib/auth')
jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn().mockResolvedValue({ id: 'test-user', email: 'test@test.com', name: 'Test', image: null }),
  isAuthError: jest.fn().mockReturnValue(false),
}))

// Mock the database and duplicate detection functions
jest.mock('@/lib/db-utils')
jest.mock('@/lib/db-queries')
jest.mock('@/lib/duplicate-detection')
jest.mock('@/db', () => ({
  db: {
    select: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  client: {
    execute: jest.fn().mockResolvedValue({ rows: [] }),
  },
}))

import { withErrorHandling } from '@/lib/db-utils'
import { detectDuplicates, batchDetectDuplicates, findDuplicateClusters } from '@/lib/duplicate-detection'
import { db } from '@/db'

const mockWithErrorHandling = withErrorHandling as jest.MockedFunction<typeof withErrorHandling>
const mockDetectDuplicates = detectDuplicates as jest.MockedFunction<typeof detectDuplicates>
const mockBatchDetectDuplicates = batchDetectDuplicates as jest.MockedFunction<typeof batchDetectDuplicates>
const mockFindDuplicateClusters = findDuplicateClusters as jest.MockedFunction<typeof findDuplicateClusters>

// Mock places data — minimal shape since these are used with mocked functions
const mockPlaces = [
  {
    id: 'place-1',
    name: 'Sagrada Familia',
    kind: 'landmark',
    city: 'Barcelona',
    country: 'ES',
    confidence: 0.95,
    coords: { lat: 41.4036, lon: 2.1744 }
  },
  {
    id: 'place-2',
    name: 'Basílica de la Sagrada Família',
    kind: 'church',
    city: 'Barcelona',
    country: 'ES',
    confidence: 0.92,
    coords: { lat: 41.4036, lon: 2.1744 }
  },
  {
    id: 'place-3',
    name: 'Park Güell',
    kind: 'park',
    city: 'Barcelona',
    country: 'ES',
    confidence: 0.88,
    coords: { lat: 41.4145, lon: 2.1527 }
  }
] as any[]

describe('/api/places/duplicates', () => {
  beforeEach(async () => {
    jest.clearAllMocks()
    mockWithErrorHandling.mockImplementation((fn) => fn())
    // Clear the module-level cache between tests
    await DELETE()
  })

  describe('GET /api/places/duplicates - Single Mode', () => {
    it('finds duplicates for a specific place', async () => {
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPlaces[0]])
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      const mockDuplicateResult = {
        originalPlace: mockPlaces[0],
        potentialDuplicates: [
          {
            place: mockPlaces[1],
            confidence: 0.89,
            factors: {
              nameScore: 0.85,
              locationScore: 1.0,
              kindMatch: false,
              cityMatch: true,
              countryMatch: true
            },
            reasoning: ['Names are very similar', 'Same location', 'Both in Barcelona']
          }
        ],
        hasHighConfidenceDuplicates: true,
        totalCandidates: 2
      }

      mockDetectDuplicates.mockReturnValue(mockDuplicateResult)

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single&placeId=place-1')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.status).toBe('success')
      expect(data.mode).toBe('single')
      expect(data.result.potentialDuplicates).toHaveLength(1)
      expect(data.result.potentialDuplicates[0].confidence).toBe(0.89)
      expect(data.performance.candidatesChecked).toBe(2)
      expect(data.performance.duplicatesFound).toBe(1)
    })

    it('returns 404 for non-existent place', async () => {
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([])
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single&placeId=non-existent')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(404)
      expect(data.status).toBe('error')
      expect(data.message).toBe('Place not found')
    })

    it('requires placeId for single mode', async () => {
      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.status).toBe('error')
      expect(data.message).toBe('placeId is required for single mode')
    })
  })

  describe('GET /api/places/duplicates - Batch Mode', () => {
    it('finds duplicates for multiple places', async () => {
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue(mockPlaces)
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      const mockBatchResults = new Map([
        ['place-1', {
          originalPlace: mockPlaces[0],
          potentialDuplicates: [
            {
              place: mockPlaces[1],
              confidence: 0.89,
              factors: {
                nameScore: 0.85,
                locationScore: 1.0,
                kindMatch: false,
                cityMatch: true,
                countryMatch: true
              },
              reasoning: ['Very similar names', 'Same location']
            }
          ],
          hasHighConfidenceDuplicates: true,
          totalCandidates: 2
        }]
      ])

      mockBatchDetectDuplicates.mockResolvedValue(mockBatchResults)

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=batch&status=inbox')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.status).toBe('success')
      expect(data.mode).toBe('batch')
      expect(data.results['place-1']).toBeDefined()
      expect(data.summary.totalPlaces).toBe(3)
      expect(data.summary.placesWithDuplicates).toBe(1)
      expect(data.summary.totalDuplicateMatches).toBe(1)
    })

    it('handles empty results gracefully', async () => {
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([])
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=batch')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.status).toBe('success')
      expect(data.mode).toBe('batch')
      expect(data.summary.totalPlaces).toBe(0)
    })
  })

  describe('GET /api/places/duplicates - Clusters Mode', () => {
    it('finds duplicate clusters', async () => {
      // Chain mock that resolves to mockPlaces via .limit() and to [] via direct await (getDismissedPairsSet)
      const chain: any = {
        from: jest.fn().mockImplementation(() => chain),
        where: jest.fn().mockImplementation(() => chain),
        innerJoin: jest.fn().mockImplementation(() => chain),
        limit: jest.fn().mockResolvedValue(mockPlaces),
        then: jest.fn().mockImplementation((resolve: any) => Promise.resolve([]).then(resolve)),
      }
      ;(db as any).select = jest.fn().mockReturnValue(chain)

      const mockBatchResults = new Map()
      mockBatchDetectDuplicates.mockResolvedValue(mockBatchResults)

      const mockClusters = [
        {
          id: 'cluster-1',
          places: [mockPlaces[0], mockPlaces[1]],
          avgConfidence: 0.89,
          weakestIncludedScore: 0.89,
          cluster_id: 'cluster-1',
          edges: [],
          leftOut: [],
          mergedOn: null,
        }
      ]

      mockFindDuplicateClusters.mockReturnValue(mockClusters)

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=clusters&minConfidence=0.7')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.status).toBe('success')
      expect(data.mode).toBe('clusters')
      expect(data.clusters).toHaveLength(1)
      expect(data.clusters[0].places).toHaveLength(2)
      expect(data.possible).toEqual([])
      expect(data.summary.totalClusters).toBe(1)
      expect(data.summary.largestClusterSize).toBe(2)
    })

    it('handles insufficient data for clustering', async () => {
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPlaces[0]]),
        then: jest.fn().mockImplementation((resolve: (value: unknown[]) => unknown) => Promise.resolve([]).then(resolve)),
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=clusters')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.status).toBe('success')
      expect(data.mode).toBe('clusters')
      expect(data.clusters).toHaveLength(0)
      expect(data.possible).toEqual([])
      expect(data.summary.totalPlaces).toBe(1)
    })
  })

  describe('Query Parameter Validation', () => {
    it('validates confidence threshold', async () => {
      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single&placeId=place-1&minConfidence=1.5')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.status).toBe('error')
      expect(data.message).toBe('Invalid query parameters')
    })

    it('validates limit parameter', async () => {
      const url = new URL('http://localhost:3000/api/places/duplicates?mode=batch&limit=6000')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.status).toBe('error')
    })

    it('validates status parameter', async () => {
      const url = new URL('http://localhost:3000/api/places/duplicates?mode=batch&status=invalid')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.status).toBe('error')
    })

    it('validates mode parameter', async () => {
      const url = new URL('http://localhost:3000/api/places/duplicates?mode=invalid')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.status).toBe('error')
    })
  })

  describe('Caching', () => {
    it('returns cached results when available', async () => {
      // First request
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPlaces[0]])
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      mockDetectDuplicates.mockReturnValue({
        originalPlace: mockPlaces[0],
        potentialDuplicates: [],
        hasHighConfidenceDuplicates: false,
        totalCandidates: 2
      })

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single&placeId=place-1')
      const request1 = new NextRequest(url)
      const request2 = new NextRequest(url)

      const response1 = await GET(request1)
      const data1 = await response1.json()

      const response2 = await GET(request2)
      const data2 = await response2.json()

      expect(data1.cached).toBe(false)
      expect(data2.cached).toBe(true)
    })

    it('keeps place fields in the cache when the sidebar asks for a slim body', async () => {
      const chain: any = {
        from: jest.fn().mockImplementation(() => chain),
        where: jest.fn().mockImplementation(() => chain),
        innerJoin: jest.fn().mockImplementation(() => chain),
        limit: jest.fn().mockResolvedValue(mockPlaces),
        then: jest.fn().mockImplementation((resolve: (value: unknown[]) => unknown) => Promise.resolve([]).then(resolve)),
      }
      ;(db as any).select = jest.fn().mockReturnValue(chain)
      mockBatchDetectDuplicates.mockResolvedValue(new Map())

      const rich = {
        ...mockPlaces[0],
        description: 'Basilica',
        address: 'Carrer de Mallorca',
        notes: 'Go early',
        tags: ['gaudi'],
        confidence: 0.95,
      }
      const other = { ...mockPlaces[1], description: 'Copy', confidence: 0.2 }
      mockFindDuplicateClusters.mockReturnValue([{
        id: 'cluster-1',
        cluster_id: 'cluster-1',
        places: [rich, other],
        avgConfidence: 0.89,
        weakestIncludedScore: 0.89,
        edges: [],
        leftOut: [],
        mergedOn: null,
      }])

      const slimUrl = new URL('http://localhost:3000/api/places/duplicates?mode=clusters&minConfidence=0.7&limit=1000&includeReasoning=false')
      const fullUrl = new URL('http://localhost:3000/api/places/duplicates?mode=clusters&minConfidence=0.7&limit=1000')

      const slim = await GET(new NextRequest(slimUrl))
      const slimData = await slim.json()
      expect(slimData.cached).toBe(false)
      expect(slimData.clusters[0].places[0].name).toBe('Sagrada Familia')
      expect(slimData.clusters[0].places[0].description).toBeUndefined()
      expect(slimData.clusters[0].places[0].address).toBeUndefined()
      expect(slimData.clusters[0].places[0].notes).toBeUndefined()
      expect(slimData.clusters[0].places[0].tags).toBeUndefined()
      expect(slimData.clusters[0].places[0].confidence).toBeUndefined()

      const full = await GET(new NextRequest(fullUrl))
      const fullData = await full.json()
      expect(fullData.cached).toBe(true)
      expect(fullData.clusters[0].places[0].description).toBe('Basilica')
      expect(fullData.clusters[0].places[0].address).toBe('Carrer de Mallorca')
      expect(fullData.clusters[0].places[0].notes).toBe('Go early')
      expect(fullData.clusters[0].places[0].tags).toEqual(['gaudi'])
      expect(fullData.clusters[0].places[0].confidence).toBe(0.95)
    })
  })

  describe('Performance Monitoring', () => {
    it('includes performance metrics', async () => {
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPlaces[0]])
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      mockDetectDuplicates.mockReturnValue({
        originalPlace: mockPlaces[0],
        potentialDuplicates: [],
        hasHighConfidenceDuplicates: false,
        totalCandidates: 2
      })

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single&placeId=place-1')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(data.performance).toBeDefined()
      expect(data.performance.candidatesChecked).toBe(2)
      expect(data.performance.duplicatesFound).toBe(0)
      expect(data.performance.highConfidenceMatches).toBe(0)
    })
  })

  describe('DELETE /api/places/duplicates', () => {
    it('clears cache successfully', async () => {
      const response = await DELETE()
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.status).toBe('success')
      expect(data.message).toBe('Duplicate detection cache cleared')
    })
  })

  describe('OPTIONS /api/places/duplicates', () => {
    it('returns API documentation', async () => {
      const response = await OPTIONS()
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.status).toBe('info')
      expect(data.documentation).toBeDefined()
      expect(data.documentation.endpoint).toBe('/api/places/duplicates')
      expect(data.documentation.modes).toBeDefined()
      expect(data.documentation.modes.single).toBe('Find duplicates for a specific place')
      expect(data.documentation.modes.batch).toBe('Find duplicates for multiple places')
      expect(data.documentation.modes.clusters).toBe('Find groups of similar places')
    })
  })

  describe('Error Handling', () => {
    it('handles database errors gracefully', async () => {
      mockWithErrorHandling.mockImplementation(() => {
        throw new Error('Database connection failed')
      })

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single&placeId=place-1')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.status).toBe('error')
      expect(data.message).toBe('Request failed')
      expect(data.message).not.toContain('Database connection failed')
    })

    it('handles duplicate detection algorithm errors', async () => {
      const mockDbSelect = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPlaces[0]])
      }
      ;(db as any).select = jest.fn().mockReturnValue(mockDbSelect)

      mockDetectDuplicates.mockImplementation(() => {
        throw new Error('Algorithm error')
      })

      const url = new URL('http://localhost:3000/api/places/duplicates?mode=single&placeId=place-1')
      const request = new NextRequest(url)

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.status).toBe('error')
    })
  })
})