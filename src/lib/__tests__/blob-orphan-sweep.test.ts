/** @jest-environment node */

jest.mock('@/lib/shared-blob', () => ({ getBlobUrlsReferencedByAnyTenant: jest.fn() }));

import { sweepUnregisteredUserUploads, type BlobOrphanSweepDependencies } from '@/lib/blob-orphan-sweep';

const priorToken = process.env.BLOB_READ_WRITE_TOKEN;
const old = 'https://store.public.blob.vercel-storage.com/u/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/old.jpg';
const oldSecond = 'https://store.public.blob.vercel-storage.com/u/dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd/second.jpg';
const recent = 'https://store.public.blob.vercel-storage.com/u/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/recent.jpg';
const referenced = 'https://store.public.blob.vercel-storage.com/u/cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc/referenced.jpg';

const NOW = Date.parse('2026-01-03T23:59:00.000Z');
const OLD_AT = '2026-01-01T00:00:00.000Z';
const RECENT_AT = '2026-01-03T23:30:00.000Z';

function entry(url: string, uploadedAt: string) {
  return { pathname: new URL(url).pathname.slice(1), url, uploadedAt };
}

afterAll(() => {
  if (priorToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
  else process.env.BLOB_READ_WRITE_TOKEN = priorToken;
});

function dependencies(overrides: Partial<BlobOrphanSweepDependencies> = {}): BlobOrphanSweepDependencies {
  return {
    listPage: jest.fn().mockResolvedValue({
      blobs: [entry(old, OLD_AT), entry(recent, RECENT_AT), entry(referenced, OLD_AT)],
      hasMore: false,
    }),
    getReferencedUrls: jest.fn().mockResolvedValue(new Set([referenced])),
    deleteBlobs: jest.fn().mockResolvedValue(undefined),
    isAllowedPublicUrl: (url) => url.startsWith('https://store.public.blob.vercel-storage.com/'),
    nowMs: () => NOW,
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
      hasMore: false,
    });
    expect(deps.listPage).toHaveBeenCalledWith({
      prefix: 'u/', limit: 1000, token: 'vercel_blob_rw_test_token',
    });
    expect(deps.getReferencedUrls).toHaveBeenCalledWith([old, referenced]);
    expect(deps.deleteBlobs).toHaveBeenCalledWith([old]);
  });

  it('judges an upload skipped for age again on the next run instead of treating it as visited', async () => {
    let clock = NOW;
    const deps = dependencies({
      listPage: jest.fn().mockResolvedValue({ blobs: [entry(recent, RECENT_AT)], hasMore: false }),
      nowMs: () => clock,
    });

    const first = await sweepUnregisteredUserUploads(deps);
    expect(first.deleted).toBe(0);
    expect(deps.deleteBlobs).toHaveBeenLastCalledWith([]);

    clock = NOW + 2 * 24 * 60 * 60 * 1000;
    const second = await sweepUnregisteredUserUploads(deps);
    expect(second.deleted).toBe(1);
    expect(deps.deleteBlobs).toHaveBeenLastCalledWith([recent]);
  });

  it('scans the whole listing in one invocation', async () => {
    const deps = dependencies({
      listPage: jest.fn()
        .mockResolvedValueOnce({ blobs: [entry(old, OLD_AT)], cursor: 'page-2', hasMore: true })
        .mockResolvedValueOnce({ blobs: [entry(oldSecond, OLD_AT)], hasMore: false }),
    });

    await expect(sweepUnregisteredUserUploads(deps)).resolves.toMatchObject({ scanned: 2, deleted: 2 });
    expect(deps.listPage).toHaveBeenNthCalledWith(1, {
      prefix: 'u/', limit: 1000, token: 'vercel_blob_rw_test_token',
    });
    expect(deps.listPage).toHaveBeenNthCalledWith(2, {
      prefix: 'u/', limit: 1000, token: 'vercel_blob_rw_test_token', cursor: 'page-2',
    });
    expect(deps.deleteBlobs).toHaveBeenCalledWith([old]);
    expect(deps.deleteBlobs).toHaveBeenCalledWith([oldSecond]);
  });

  it('stops paging once the invocation time budget is spent', async () => {
    let clock = NOW;
    let page = 0;
    const deps = dependencies({
      listPage: jest.fn().mockImplementation(async () => {
        page += 1;
        clock += 60 * 60 * 1000;
        return { blobs: [], cursor: `page-${page}`, hasMore: true };
      }),
      nowMs: () => clock,
    });

    await expect(sweepUnregisteredUserUploads(deps)).resolves.toMatchObject({ hasMore: true });
    expect(deps.listPage).toHaveBeenCalledTimes(1);
  });

  it('refuses a truncated listing that claims more pages but has no cursor', async () => {
    const deps = dependencies({
      listPage: jest.fn().mockResolvedValue({ blobs: [], hasMore: true }),
    });
    await expect(sweepUnregisteredUserUploads(deps)).rejects.toThrow('missing its cursor');
    expect(deps.deleteBlobs).not.toHaveBeenCalled();
  });
});
