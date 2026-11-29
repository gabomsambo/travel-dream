/**
 * @jest-environment node
 */
jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn(),
  isAuthError: jest.fn((err: unknown) => err instanceof Error && err.message === 'Unauthorized'),
}));
jest.mock('@/lib/spend-guard', () => {
  class SpendLimitError extends Error {
    constructor(readonly code: 'limit' | 'unavailable', provider: string) {
      super(`spend ${code}: ${provider}`);
      this.name = 'SpendLimitError';
    }
  }
  return { reserveSpend: jest.fn().mockResolvedValue(undefined), SpendLimitError };
});
jest.mock('@/lib/redis-json-cache', () => ({
  cacheKey: (_namespace: string, input: string) => input,
  getOrLoadCachedJson: async (_key: string, _ttl: number, load: () => Promise<unknown>) => load(),
}));

import { NextRequest } from 'next/server';
import { GET as autocompleteGET } from '@/app/api/google-places/autocomplete/route';
import { GET as detailsGET } from '@/app/api/google-places/details/route';
import { requireAuthForApi } from '@/lib/auth-helpers';
import { reserveSpend, SpendLimitError } from '@/lib/spend-guard';

const mockRequireAuth = requireAuthForApi as jest.MockedFunction<typeof requireAuthForApi>;
const mockReserveSpend = reserveSpend as jest.Mock;

function req(path: string): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`);
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.GOOGLE_PLACES_API_KEY = 'test-key';
  mockRequireAuth.mockResolvedValue({ id: 'user_1', email: 'u@x', name: 'U', image: null });
  global.fetch = jest.fn();
});

describe('Google Places language', () => {
  it('asks autocomplete for English predictions', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'ZERO_RESULTS', predictions: [] }),
    });

    const res = await autocompleteGET(req('/api/google-places/autocomplete?input=Miradouro&sessionToken=session_1'));
    expect(res.status).toBe(200);

    const url = new URL((global.fetch as jest.Mock).mock.calls[0][0] as string);
    expect(url.searchParams.get('language')).toBe('en');
    expect(url.searchParams.get('input')).toBe('Miradouro');
    expect(url.searchParams.get('sessiontoken')).toBe('session_1');
  });

  it('rejects autocomplete without a billing session token before calling Google', async () => {
    const res = await autocompleteGET(req('/api/google-places/autocomplete?input=Miradouro'));
    expect(res.status).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('returns the spend-limit copy from autocomplete instead of a generic failure', async () => {
    const limit = new SpendLimitError('limit', 'places-autocomplete');
    mockReserveSpend.mockRejectedValueOnce(limit);

    const res = await autocompleteGET(req('/api/google-places/autocomplete?input=Miradouro&sessionToken=session_1'));
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toBe(limit.message);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('returns the spend-limit copy from place details instead of a generic failure', async () => {
    const limit = new SpendLimitError('limit', 'places-details');
    mockReserveSpend.mockRejectedValueOnce(limit);

    const res = await detailsGET(req('/api/google-places/details?placeId=place_1'));
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toBe(limit.message);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('asks place details for English address components', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 'OK',
        result: {
          place_id: 'place_1',
          name: 'Miradouro',
          formatted_address: 'Lisbon, Portugal',
          geometry: { location: { lat: 38.7, lng: -9.1 } },
          address_components: [
            { long_name: 'Lisbon', short_name: 'Lisbon', types: ['locality'] },
            { long_name: 'Portugal', short_name: 'PT', types: ['country'] },
          ],
        },
      }),
    });

    const res = await detailsGET(req('/api/google-places/details?placeId=place_1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.city).toBe('Lisbon');

    const url = new URL((global.fetch as jest.Mock).mock.calls[0][0] as string);
    expect(url.searchParams.get('language')).toBe('en');
    expect(url.searchParams.get('place_id')).toBe('place_1');
  });
});
