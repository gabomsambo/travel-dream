/**
 * @jest-environment node
 *
 * `blobUrl` arrives from the client and is fetched server-side (and stored as
 * `sources.uri`, which the privileged cron fetches again). It must be pinned to
 * the blob store before either happens.
 */

// ── Module mocks (BEFORE imports) ──────────────────────────────────────
jest.mock('@/db', () => ({
  db: { select: jest.fn(), update: jest.fn(), insert: jest.fn(), transaction: jest.fn() },
}));

jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn(),
  isAuthError: jest.fn((err: unknown) => err instanceof Error && err.message === 'Unauthorized'),
}));

jest.mock('@/lib/db-utils', () => ({
  withErrorHandling: jest.fn(async (fn: () => Promise<unknown>) => fn()),
  withTransaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      insert: jest.fn().mockReturnValue({
        values: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([{ id: 'src_test-new' }]),
        }),
      }),
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockImplementation(() => {
            const pending = Promise.resolve(undefined) as Promise<undefined> & { returning: jest.Mock };
            pending.returning = jest.fn().mockResolvedValue([{ status: 'active' }]);
            return pending;
          }),
        }),
      }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockImplementation(() => {
            const rows = Promise.resolve([{ id: 'src_test-new' }]) as Promise<unknown> & {
              limit: () => Promise<Array<{ meta: null }>>;
            };
            rows.limit = () => Promise.resolve([{ meta: null }]);
            return rows;
          }),
        }),
      }),
    })
  ),
  generateSourceId: jest.fn().mockReturnValue('src_test-new'),
}));

jest.mock('@/lib/db-mutations', () => ({
  createSource: jest.fn().mockResolvedValue({ id: 'src_test-new' }),
  createAttachment: jest.fn().mockResolvedValue({ id: 'att_test-new' }),
  updateCollection: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/db-queries', () => ({
  getCollectionById: jest.fn(),
}));

jest.mock('@/lib/shared-blob', () => ({
  releaseBlobIfUnreferencedByAnyTenant: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@vercel/blob', () => ({
  del: jest.fn().mockResolvedValue(undefined),
}));

// ── Imports (after mocks) ──────────────────────────────────────────────
import { isAllowedBlobUrl } from '@/lib/blob-url';
import { isAllowedPrivateBlobUrl } from '@/lib/tiktok-private-blob';
import { userBlobPrefix } from '@/lib/blob-ownership';
import { POST as REGISTER_POST } from '@/app/api/mass-upload/register/route';
import { POST as UPLOAD_BLOB_COMPLETE } from '@/app/api/upload/blob-complete/route';
import { POST as ATTACHMENT_BLOB_COMPLETE } from '@/app/api/places/[id]/attachments/blob-complete/route';
import { POST as COVER_BLOB_COMPLETE } from '@/app/api/collections/[id]/cover/blob-complete/route';
import { del } from '@vercel/blob';
import { releaseBlobIfUnreferencedByAnyTenant } from '@/lib/shared-blob';
import { db } from '@/db';
import { requireAuthForApi } from '@/lib/auth-helpers';
import { createSource, createAttachment, updateCollection } from '@/lib/db-mutations';
import { getCollectionById } from '@/lib/db-queries';
import { createMockUser, createMockSession } from '../helpers/mass-upload-helpers';
import { mockSelect } from '../helpers/authz-helpers';

const mockDb = db as unknown as { select: jest.Mock };
const mockRequireAuth = requireAuthForApi as jest.MockedFunction<typeof requireAuthForApi>;
const mockCreateSource = createSource as jest.Mock;
const mockCreateAttachment = createAttachment as jest.Mock;
const mockUpdateCollection = updateCollection as jest.Mock;
const mockGetCollectionById = getCollectionById as jest.Mock;
const mockDel = del as jest.Mock;

const CALLER = createMockUser({ id: 'user_caller' });
const CALLER_PREFIX = userBlobPrefix(CALLER.id);
const ALLOWED = `https://teststore.public.blob.vercel-storage.com/${CALLER_PREFIX}a.jpg`;
const OTHER_USER_BLOB = `https://teststore.public.blob.vercel-storage.com/${userBlobPrefix('user_other')}a.jpg`;
// Off-store URLs the server must refuse to fetch or persist
const OFF_STORE = 'https://example.com/a.jpg';
const INTERNAL = 'http://127.0.0.1/a.jpg';
const LOOKALIKE = 'https://public.blob.vercel-storage.com.example.com/a.jpg';

function jsonRequest(url: string, body: Record<string, unknown>) {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as never;
}

describe('isAllowedBlobUrl', () => {
  it('accepts a Vercel Blob store URL', () => {
    expect(isAllowedBlobUrl(ALLOWED)).toBe(true);
  });

  it.each([
    ['an arbitrary external host', OFF_STORE],
    ['a loopback address', INTERNAL],
    ['a suffix look-alike host', LOOKALIKE],
    ['a non-https scheme', 'http://teststore.public.blob.vercel-storage.com/a.jpg'],
    ['a malformed URL', 'not-a-url'],
    // Private-store URLs are only accepted by the two TikTok photo routes, via
    // `isAllowedPrivateBlobUrl()`; the public allow-list every upload route
    // uses must never admit them.
    ['a private Vercel Blob store host', 'https://teststore.private.blob.vercel-storage.com/a.jpg'],
  ])('rejects %s', (_label, url) => {
    expect(isAllowedBlobUrl(url)).toBe(false);
  });

  it('accepts a host named in BLOB_ALLOWED_HOSTS', () => {
    const previous = process.env.BLOB_ALLOWED_HOSTS;
    process.env.BLOB_ALLOWED_HOSTS = 'my-store.public.blob.vercel-storage.com';
    try {
      expect(isAllowedBlobUrl('https://my-store.public.blob.vercel-storage.com/a.jpg')).toBe(true);
      expect(isAllowedBlobUrl(OFF_STORE)).toBe(false);
    } finally {
      process.env.BLOB_ALLOWED_HOSTS = previous;
    }
  });

  it('requires exact public and private hosts in production', () => {
    const env = process.env as Record<string, string | undefined>;
    const previousHosts = env.BLOB_ALLOWED_HOSTS;
    const previousNodeEnv = env.NODE_ENV;
    env.NODE_ENV = 'production';
    delete env.BLOB_ALLOWED_HOSTS;
    try {
      expect(isAllowedBlobUrl('https://teststore.public.blob.vercel-storage.com/a.jpg')).toBe(false);
      expect(isAllowedPrivateBlobUrl('https://teststore.private.blob.vercel-storage.com/a.jpg')).toBe(false);
      env.BLOB_ALLOWED_HOSTS = 'pinned.public.blob.vercel-storage.com,pinned.private.blob.vercel-storage.com';
      expect(isAllowedBlobUrl('https://pinned.public.blob.vercel-storage.com/a.jpg')).toBe(true);
      expect(isAllowedBlobUrl('https://other.public.blob.vercel-storage.com/a.jpg')).toBe(false);
      expect(isAllowedBlobUrl('https://pinned.private.blob.vercel-storage.com/a.jpg')).toBe(false);
      expect(isAllowedPrivateBlobUrl('https://pinned.private.blob.vercel-storage.com/a.jpg')).toBe(true);
      expect(isAllowedPrivateBlobUrl('https://pinned.public.blob.vercel-storage.com/a.jpg')).toBe(false);
    } finally {
      if (previousHosts === undefined) delete env.BLOB_ALLOWED_HOSTS;
      else env.BLOB_ALLOWED_HOSTS = previousHosts;
      if (previousNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = previousNodeEnv;
    }
  });
});

describe('POST /api/mass-upload/register', () => {
  const body = {
    sessionId: 'session_test-1',
    blobUrl: ALLOWED,
    originalName: 'photo.jpg',
    fileSize: 1024,
    mimeType: 'image/jpeg',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockRequireAuth.mockResolvedValue(CALLER);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      body: new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array(8)); controller.close(); },
      }),
    }) as unknown as typeof fetch;
    mockDb.select
      // 1. session lookup  2. duplicate-hash lookup (no duplicate)
      .mockReturnValueOnce(mockSelect([createMockSession({ userId: CALLER.id })]).chain)
      .mockReturnValue(mockSelect([]).chain);
  });

  it.each([
    ['an off-store host', OFF_STORE],
    ['a loopback address', INTERNAL],
    ['a suffix look-alike host', LOOKALIKE],
  ])('rejects %s with 400 without fetching it', async (_label, blobUrl) => {
    const res = await REGISTER_POST(
      jsonRequest('http://localhost:3000/api/mass-upload/register', { ...body, blobUrl })
    );

    expect(res.status).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('still accepts a real blob URL', async () => {
    const res = await REGISTER_POST(
      jsonRequest('http://localhost:3000/api/mass-upload/register', body)
    );

    expect(res.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(
      ALLOWED,
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
    );
  });

  it("rejects a blob URL under another user's prefix before fetching", async () => {
    const res = await REGISTER_POST(
      jsonRequest('http://localhost:3000/api/mass-upload/register', { ...body, blobUrl: OTHER_USER_BLOB })
    );
    expect(res.status).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('POST /api/upload/blob-complete', () => {
  const body = {
    sessionId: 'session_test-1',
    blobUrl: ALLOWED,
    originalName: 'photo.jpg',
    fileSize: 1024,
    mimeType: 'image/jpeg',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockRequireAuth.mockResolvedValue(CALLER);
    mockDb.select.mockReturnValue(mockSelect([createMockSession({ userId: CALLER.id })]).chain);
  });

  it('rejects an off-store URL with 400 and stores nothing', async () => {
    const res = await UPLOAD_BLOB_COMPLETE(
      jsonRequest('http://localhost:3000/api/upload/blob-complete', { ...body, blobUrl: OFF_STORE })
    );

    expect(res.status).toBe(400);
    expect(mockCreateSource).not.toHaveBeenCalled();
  });

  it("rejects another user's key prefix with 400 and stores nothing", async () => {
    const res = await UPLOAD_BLOB_COMPLETE(
      jsonRequest('http://localhost:3000/api/upload/blob-complete', { ...body, blobUrl: OTHER_USER_BLOB })
    );
    expect(res.status).toBe(400);
    expect(mockCreateSource).not.toHaveBeenCalled();
  });
});

describe('POST /api/places/[id]/attachments/blob-complete', () => {
  const body = {
    blobUrl: ALLOWED,
    originalName: 'photo.jpg',
    fileSize: 1024,
    mimeType: 'image/jpeg',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockRequireAuth.mockResolvedValue(CALLER);
    mockDb.select.mockReturnValue(mockSelect([{ id: 'plc_1', userId: CALLER.id }]).chain);
  });

  it('rejects an off-store URL with 400 and stores nothing', async () => {
    const res = await ATTACHMENT_BLOB_COMPLETE(
      jsonRequest('http://localhost:3000/api/places/plc_1/attachments/blob-complete', {
        ...body,
        blobUrl: OFF_STORE,
      }),
      { params: Promise.resolve({ id: 'plc_1' }) }
    );

    expect(res.status).toBe(400);
    expect(mockCreateAttachment).not.toHaveBeenCalled();
  });

  it('still accepts a real blob URL for the place owner', async () => {
    const res = await ATTACHMENT_BLOB_COMPLETE(
      jsonRequest('http://localhost:3000/api/places/plc_1/attachments/blob-complete', body),
      { params: Promise.resolve({ id: 'plc_1' }) }
    );

    expect(res.status).toBe(200);
    expect(mockCreateAttachment).toHaveBeenCalledTimes(1);
  });

  it("rejects another user's key prefix for a place attachment", async () => {
    const res = await ATTACHMENT_BLOB_COMPLETE(
      jsonRequest('http://localhost:3000/api/places/plc_1/attachments/blob-complete', {
        ...body,
        blobUrl: OTHER_USER_BLOB,
      }),
      { params: Promise.resolve({ id: 'plc_1' }) },
    );
    expect(res.status).toBe(400);
    expect(mockCreateAttachment).not.toHaveBeenCalled();
  });
});

describe('POST /api/collections/[id]/cover/blob-complete', () => {
  const COLLECTION_ID = 'col_1';
  const url = `http://localhost:3000/api/collections/${COLLECTION_ID}/cover/blob-complete`;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRequireAuth.mockResolvedValue(CALLER);
    mockGetCollectionById.mockResolvedValue({ id: COLLECTION_ID, coverImageUrl: null });
  });

  it.each([
    ['an off-store URL', OFF_STORE],
    ['a loopback address', INTERNAL],
    ['a suffix look-alike host', LOOKALIKE],
  ])('rejects %s with 400 and stores nothing', async (_label, blobUrl) => {
    const res = await COVER_BLOB_COMPLETE(jsonRequest(url, { blobUrl }), {
      params: Promise.resolve({ id: COLLECTION_ID }),
    });

    expect(res.status).toBe(400);
    expect(mockUpdateCollection).not.toHaveBeenCalled();
  });

  it('stores the blob URL for the collection owner', async () => {
    const res = await COVER_BLOB_COMPLETE(jsonRequest(url, { blobUrl: ALLOWED }), {
      params: Promise.resolve({ id: COLLECTION_ID }),
    });

    expect(res.status).toBe(200);
    expect(mockUpdateCollection).toHaveBeenCalledWith(
      COLLECTION_ID,
      { coverImageUrl: ALLOWED },
      CALLER.id
    );
  });

  it("rejects another user's key prefix for a collection cover", async () => {
    const res = await COVER_BLOB_COMPLETE(jsonRequest(url, { blobUrl: OTHER_USER_BLOB }), {
      params: Promise.resolve({ id: COLLECTION_ID }),
    });
    expect(res.status).toBe(400);
    expect(mockUpdateCollection).not.toHaveBeenCalled();
  });

  it('404s for a collection the caller does not own, without storing', async () => {
    // getCollectionById is ownership-scoped, so a foreign id resolves to nothing.
    mockGetCollectionById.mockResolvedValue(undefined);

    const res = await COVER_BLOB_COMPLETE(jsonRequest(url, { blobUrl: ALLOWED }), {
      params: Promise.resolve({ id: COLLECTION_ID }),
    });

    expect(res.status).toBe(404);
    expect(mockUpdateCollection).not.toHaveBeenCalled();
  });

  it('reclaims the previous cover blob it owned', async () => {
    const previous = `https://teststore.public.blob.vercel-storage.com/collections/${COLLECTION_ID}/cover-1.jpg`;
    mockGetCollectionById.mockResolvedValue({ id: COLLECTION_ID, coverImageUrl: previous });

    await COVER_BLOB_COMPLETE(jsonRequest(url, { blobUrl: ALLOWED }), {
      params: Promise.resolve({ id: COLLECTION_ID }),
    });

    expect(releaseBlobIfUnreferencedByAnyTenant).toHaveBeenCalledWith(previous, {}, '[Cover Blob Complete]');
  });

  it('never deletes a cover that points at a place photo', async () => {
    // Covers set from an existing attachment share that attachment's blob.
    const attachmentBlob = 'https://teststore.public.blob.vercel-storage.com/places/plc_1/photo.jpg';
    mockGetCollectionById.mockResolvedValue({ id: COLLECTION_ID, coverImageUrl: attachmentBlob });

    await COVER_BLOB_COMPLETE(jsonRequest(url, { blobUrl: ALLOWED }), {
      params: Promise.resolve({ id: COLLECTION_ID }),
    });

    expect(mockDel).not.toHaveBeenCalled();
  });
});
