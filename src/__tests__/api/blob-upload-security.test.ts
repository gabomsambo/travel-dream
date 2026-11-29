/** @jest-environment node */

jest.mock('@vercel/blob/client', () => ({ handleUpload: jest.fn() }));
jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn(),
  isAuthError: jest.fn((error: unknown) => error instanceof Error && error.message === 'Unauthorized'),
}));
jest.mock('@/lib/spend-guard', () => ({
  reserveSpend: jest.fn().mockResolvedValue(undefined),
  SpendLimitError: class SpendLimitError extends Error {
    constructor(readonly code: 'limit' | 'unavailable', provider: string) {
      super(`${code}:${provider}`);
    }
  },
}));

import { handleUpload } from '@vercel/blob/client';
import { GET, POST } from '@/app/api/blob/upload/route';
import { requireAuthForApi } from '@/lib/auth-helpers';
import { reserveSpend } from '@/lib/spend-guard';
import { userBlobPrefix } from '@/lib/blob-ownership';

const user = { id: 'blob-user', email: 'blob@example.test', name: 'Blob User', image: null };
const prefix = userBlobPrefix(user.id);
const store = 'https://teststore.public.blob.vercel-storage.com';

function request(body: unknown = {}): Request {
  return new Request('http://local.test/api/blob/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  (requireAuthForApi as jest.Mock).mockResolvedValue(user);
  (handleUpload as jest.Mock).mockResolvedValue({ type: 'blob.generate-client-token', clientToken: 'signed-token' });
});

describe('/api/blob/upload namespace and quota checks', () => {
  it('returns the authenticated user prefix without caching it publicly', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ prefix });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('requires authentication before exposing the prefix', async () => {
    (requireAuthForApi as jest.Mock).mockRejectedValue(new Error('Unauthorized'));
    const response = await GET();
    expect(response.status).toBe(401);
  });

  it('reserves one daily upload and the full byte cap before issuing a token', async () => {
    const response = await POST(request() as never);
    expect(response.status).toBe(200);
    const options = (handleUpload as jest.Mock).mock.calls[0][0] as {
      onBeforeGenerateToken: (pathname: string) => Promise<Record<string, unknown>>;
    };
    const config = await options.onBeforeGenerateToken(`${prefix}photos/upload.jpg`);
    expect(config).toMatchObject({
      maximumSizeInBytes: 10 * 1024 * 1024,
      addRandomSuffix: true,
    });
    expect(config.allowedContentTypes).toEqual(expect.arrayContaining(['image/jpeg', 'image/png']));
    expect(JSON.parse(String(config.tokenPayload))).toMatchObject({ userId: user.id });
    expect(reserveSpend).toHaveBeenNthCalledWith(1, 'blob-uploads', user.id);
    expect(reserveSpend).toHaveBeenNthCalledWith(2, 'blob-bytes', user.id, 10 * 1024 * 1024);
  });

  it('rejects a token pathname outside the authenticated user namespace', async () => {
    const response = await POST(request() as never);
    const options = (handleUpload as jest.Mock).mock.calls[0][0] as {
      onBeforeGenerateToken: (pathname: string) => Promise<unknown>;
    };
    await expect(options.onBeforeGenerateToken(`${userBlobPrefix('other-user')}image.jpg`))
      .rejects.toThrow('Invalid upload path');
    expect(reserveSpend).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  it('stops token issuance when the per-user daily count is exhausted', async () => {
    const LimitError = (await import('@/lib/spend-guard')).SpendLimitError;
    (reserveSpend as jest.Mock).mockRejectedValueOnce(new LimitError('limit', 'blob-uploads'));
    const response = await POST(request() as never);
    expect(response.status).toBe(200);
    const options = (handleUpload as jest.Mock).mock.calls[0][0] as {
      onBeforeGenerateToken: (pathname: string) => Promise<unknown>;
    };
    await expect(options.onBeforeGenerateToken(`${prefix}image.jpg`)).rejects.toBeInstanceOf(LimitError);
    expect(reserveSpend).toHaveBeenCalledTimes(1);
  });

  it('checks tokenPayload ownership, user path, and exact public host at completion', async () => {
    await POST(request() as never);
    const options = (handleUpload as jest.Mock).mock.calls[0][0] as {
      onUploadCompleted: (input: { blob: { pathname: string; url: string }; tokenPayload: string }) => Promise<void>;
    };
    const valid = { pathname: `${prefix}image.jpg`, url: `${store}/${prefix}image.jpg` };
    await expect(options.onUploadCompleted({ blob: valid, tokenPayload: JSON.stringify({ userId: user.id }) }))
      .resolves.toBeUndefined();
    await expect(options.onUploadCompleted({ blob: valid, tokenPayload: JSON.stringify({ userId: 'other-user' }) }))
      .rejects.toThrow('Invalid upload completion');
    await expect(options.onUploadCompleted({
      blob: { ...valid, url: 'https://example.com/image.jpg' },
      tokenPayload: JSON.stringify({ userId: user.id }),
    })).rejects.toThrow('Invalid upload completion');
  });
});
