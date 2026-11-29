/** @jest-environment node */

jest.mock('@/lib/shared-blob', () => ({ getBlobUrlsReferencedByAnyTenant: jest.fn() }));

import { sweepUnregisteredUserUploads, type BlobOrphanSweepDependencies } from '@/lib/blob-orphan-sweep';

const priorToken = process.env.BLOB_READ_WRITE_TOKEN;
const old = 'https://store.public.blob.vercel-storage.com/u/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/old.jpg';
const recent = 'https://store.public.blob.vercel-storage.com/u/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/recent.jpg';
const referenced = 'https://store.public.blob.vercel-storage.com/u/cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc/referenced.jpg';

afterAll(() => {
  if (priorToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
  else process.env.BLOB_READ_WRITE_TOKEN = priorToken;
});

function dependencies(overrides: Partial<BlobOrphanSweepDependencies> = {}): BlobOrphanSweepDependencies {
  return {
    readCursor: jest.fn().mockResolvedValue('page-2'),
    writeCursor: jest.fn().mockResolvedValue(undefined),
    listPage: jest.fn().mockResolvedValue({
      blobs: [
        { pathname: new URL(old).pathname.slice(1), url: old, uploadedAt: '2026-01-01T00:00:00.000Z' },
        { pathname: new URL(recent).pathname.slice(1), url: recent, uploadedAt: '2026-01-03T23:30:00.000Z' },
        { pathname: new URL(referenced).pathname.slice(1), url: referenced, uploadedAt: '2026-01-01T00:00:00.000Z' },
      ],
      cursor: 'page-3',
      hasMore: true,
    }),
    getReferencedUrls: jest.fn().mockResolvedValue(new Set([referenced])),
    deleteBlobs: jest.fn().mockResolvedValue(undefined),
    isAllowedPublicUrl: (url) => url.startsWith('https://store.public.blob.vercel-storage.com/'),
    now: new Date('2026-01-03T23:59:00.000Z'),
    ...overrides,
  };
}

describe('unregistered public upload sweep', () => {
  beforeEach(() => {
    process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_token';
  });

  it('removes only unreferenced user-prefixed uploads older than 24 hours', async () => {
    const deps = dependencies();
    await expect(sweepUnregisteredUserUploads(deps)).resolves.toEqual({
      scanned: 3,
      eligible: 2,
      deleted: 1,
      referenced: 1,
      hasMore: true,
    });
    expect(deps.listPage).toHaveBeenCalledWith({
      prefix: 'u/', limit: 1000, cursor: 'page-2', token: 'vercel_blob_rw_test_token',
    });
    expect(deps.getReferencedUrls).toHaveBeenCalledWith([old, referenced]);
    expect(deps.deleteBlobs).toHaveBeenCalledWith([old]);
    expect(deps.writeCursor).toHaveBeenCalledWith('page-3');
  });

  it('clears the cursor after the final page', async () => {
    const deps = dependencies({
      listPage: jest.fn().mockResolvedValue({ blobs: [], hasMore: false }),
    });
    await sweepUnregisteredUserUploads(deps);
    expect(deps.writeCursor).toHaveBeenCalledWith(null);
  });

  it('refuses a truncated listing that claims more pages but has no cursor', async () => {
    const deps = dependencies({
      listPage: jest.fn().mockResolvedValue({ blobs: [], hasMore: true }),
    });
    await expect(sweepUnregisteredUserUploads(deps)).rejects.toThrow('missing its cursor');
    expect(deps.deleteBlobs).not.toHaveBeenCalled();
    expect(deps.writeCursor).not.toHaveBeenCalled();
  });
});
