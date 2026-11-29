jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn().mockResolvedValue({ id: 'user-1' }),
  isAuthError: jest.fn().mockReturnValue(false),
}));
jest.mock('@/lib/db-mutations', () => ({ createPlaceLink: jest.fn() }));
jest.mock('@/lib/db-utils', () => ({ NotFoundError: class NotFoundError extends Error {} }));

import { NextRequest } from 'next/server';
import { createPlaceLink } from '@/lib/db-mutations';
import { POST } from '../route';

function request(body: unknown): NextRequest {
  return new Request('http://localhost/api/places/place-1/links', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as NextRequest;
}

describe('POST /api/places/[id]/links URL validation', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each(['javascript:alert(1)', 'data:text/html,unsafe', 'ftp://example.com'])('rejects %s', async (url) => {
    const response = await POST(request({ url }), { params: Promise.resolve({ id: 'place-1' }) });

    expect(response.status).toBe(400);
    expect(createPlaceLink).not.toHaveBeenCalled();
  });

  it('accepts an absolute HTTP(S) link', async () => {
    (createPlaceLink as jest.Mock).mockResolvedValueOnce({ id: 'link-1' });
    const response = await POST(request({ url: 'https://example.com' }), { params: Promise.resolve({ id: 'place-1' }) });

    expect(response.status).toBe(200);
    expect(createPlaceLink).toHaveBeenCalled();
  });
});
