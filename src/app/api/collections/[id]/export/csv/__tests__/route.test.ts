/**
 * @jest-environment node
 */
jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn().mockResolvedValue({ id: 'user-1' }),
  isAuthError: jest.fn().mockReturnValue(false),
}));
jest.mock('@/lib/db-queries', () => ({
  getCollectionById: jest.fn(),
  getPlacesInCollection: jest.fn(),
}));

import { NextRequest } from 'next/server';
import { getCollectionById, getPlacesInCollection } from '@/lib/db-queries';
import { GET } from '../route';

function request(): NextRequest {
  return new Request('http://localhost/api/collections/col-1/export/csv') as NextRequest;
}

function place(overrides: Record<string, unknown>) {
  return {
    name: 'Place',
    description: null,
    city: null,
    country: null,
    kind: 'tip',
    coords: null,
    tags: [],
    vibes: [],
    address: null,
    website: null,
    notes: null,
    ...overrides,
  };
}

describe('GET /api/collections/[id]/export/csv', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps negative coordinates numeric and neutralizes formula text', async () => {
    (getCollectionById as jest.Mock).mockResolvedValueOnce({ id: 'col-1', name: 'Trip' });
    (getPlacesInCollection as jest.Mock).mockResolvedValueOnce([
      place({ name: '-1+cmd', coords: { lat: 48.8566, lon: -9.139 } }),
    ]);

    const response = await GET(request(), { params: Promise.resolve({ id: 'col-1' }) });
    const csv = response.body as string;

    expect(csv).toContain("'-1+cmd,");
    expect(csv).toContain(',48.8566,-9.139,');
  });
});
