jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn().mockResolvedValue({ id: 'user-1' }),
  isAuthError: jest.fn().mockReturnValue(false),
}));
jest.mock('@/lib/db-mutations', () => ({ addPlaceToCollection: jest.fn() }));
jest.mock('@/lib/db-utils', () => ({ NotFoundError: class NotFoundError extends Error {} }));

import { NextRequest } from 'next/server';
import { addPlaceToCollection } from '@/lib/db-mutations';
import { POST } from '../route';

describe('POST /api/collections/[id]/places request bounds', () => {
  it('rejects place batches above the supported limit', async () => {
    const request = new Request('http://localhost/api/collections/collection-1/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ placeIds: Array.from({ length: 101 }, (_, i) => `place-${i}`) }),
    }) as NextRequest;
    const response = await POST(request, { params: Promise.resolve({ id: 'collection-1' }) });

    expect(response.status).toBe(400);
    expect(addPlaceToCollection).not.toHaveBeenCalled();
  });
});
