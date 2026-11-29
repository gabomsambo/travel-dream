/** @jest-environment node */
import { ALICE, BOB, FIXTURE, assertLocalDatabase, readCell, resetTenantFixture } from '../helpers/tenant-fixture';

jest.mock('@vercel/blob', () => ({
  del: jest.fn(),
  get: jest.fn(),
  list: jest.fn(),
  put: jest.fn(),
}));
jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn(),
  isAuthError: jest.fn((error: unknown) => error instanceof Error && error.message === 'Unauthorized'),
}));
jest.mock('@/lib/tiktok-private-blob', () => ({
  ...jest.requireActual('@/lib/tiktok-private-blob'),
  deleteTikTokPrivateBlobs: jest.fn(),
}));

import { del, list } from '@vercel/blob';
import { deleteTikTokPrivateBlobs, tikTokImportPrefix } from '@/lib/tiktok-private-blob';
import { requireAuthForApi } from '@/lib/auth-helpers';

const PUBLIC_BLOB = 'https://store.public.blob.vercel-storage.com/alice-photo.jpg';
const SECOND_PUBLIC_BLOB = 'https://store.public.blob.vercel-storage.com/alice-second.jpg';
const PRIVATE_BLOB = 'https://travel-dream.private.blob.vercel-storage.com/tiktok-imports/alice/photo.jpg';
const PRIVATE_THUMB = 'https://travel-dream.private.blob.vercel-storage.com/thumbnails/alice/photo_thumb.jpg';
const SAVED_POST = 'https://www.tiktok.com/@alicecreator/video/7694185850497666335';
const EXTERNAL_PHOTO = 'https://images.pexels.com/photos/1/pexels-photo.jpeg';

function route() {
  return require('@/app/api/data/delete-all/route') as { DELETE: () => Promise<Response> };
}

async function insertSource(id: string, type: string, uri: string, userId = ALICE.id) {
  const { client } = require('@/db') as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> };
  };
  const now = new Date().toISOString();
  await client.execute({
    sql: `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
          VALUES (?,?,?,?,NULL,'completed','{}',?,?)`,
    args: [id, userId, type, uri, now, now],
  });
}

async function setSourceMeta(id: string, meta: Record<string, unknown>) {
  const { client } = require('@/db') as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> };
  };
  await client.execute({ sql: `UPDATE sources SET meta = ? WHERE id = ?`, args: [JSON.stringify(meta), id] });
}

async function insertAttachment(id: string, placeId: string, uri: string) {
  const { client } = require('@/db') as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> };
  };
  await client.execute({
    sql: `INSERT INTO attachments (id,place_id,type,uri,filename,thumbnail_uri,is_primary,source,created_at)
          VALUES (?,?,'photo',?,?,?,0,'pexels',?)`,
    args: [id, placeId, uri, 'external.jpg', uri, new Date().toISOString()],
  });
}

function publicDeleteBatches(): string[][] {
  return (del as jest.Mock).mock.calls.map((call: unknown[]) =>
    (Array.isArray(call[0]) ? call[0] : [call[0]]).map((url) => String(url)),
  );
}

function privateDeleteBatches(): string[][] {
  return (deleteTikTokPrivateBlobs as jest.Mock).mock.calls.map((call: unknown[]) =>
    (Array.isArray(call[0]) ? call[0] : [call[0]]).map((url) => String(url)),
  );
}

function warnings(): string {
  return (console.warn as unknown as jest.Mock).mock.calls
    .map((call: unknown[]) => call.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '))
    .join('\n');
}

const priorPrivateToken = process.env.TIKTOK_PRIVATE_BLOB_READ_WRITE_TOKEN;

beforeAll(async () => {
  assertLocalDatabase();
  await resetTenantFixture();
});

afterEach(() => {
  if (priorPrivateToken === undefined) delete process.env.TIKTOK_PRIVATE_BLOB_READ_WRITE_TOKEN;
  else process.env.TIKTOK_PRIVATE_BLOB_READ_WRITE_TOKEN = priorPrivateToken;
});

beforeEach(async () => {
  // Both tables outlive a place delete, and dismissed_duplicates references
  // users with no ON DELETE, so a leftover row makes the fixture's user reset fail.
  const { client } = require('@/db') as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> };
  };
  await client.execute({ sql: 'DELETE FROM dismissed_duplicates', args: [] });
  await client.execute({ sql: 'DELETE FROM merge_logs', args: [] });
  await resetTenantFixture();
  (requireAuthForApi as jest.Mock).mockResolvedValue(ALICE);
  delete process.env.TIKTOK_PRIVATE_BLOB_READ_WRITE_TOKEN;
  (del as jest.Mock).mockReset().mockResolvedValue(undefined);
  (list as jest.Mock).mockReset().mockResolvedValue({ blobs: [], hasMore: false });
  (deleteTikTokPrivateBlobs as jest.Mock).mockReset().mockResolvedValue({ status: 'deleted', count: 1 });
  await insertSource('src_alice_public', 'screenshot', PUBLIC_BLOB);
  await insertSource('src_alice_public_two', 'screenshot', SECOND_PUBLIC_BLOB);
  await insertSource('src_alice_private', 'screenshot', PRIVATE_BLOB);
  await insertSource('src_alice_saved_post', 'url', SAVED_POST);
  await insertAttachment('att_alice_external', 'plc_alice', EXTERNAL_PHOTO);
});

describe('DELETE /api/data/delete-all', () => {
  it('deletes each store in a single request and leaves URLs that are not blobs alone', async () => {
    const response = await route().DELETE();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });

    const publicBatches = publicDeleteBatches();
    expect(publicBatches).toHaveLength(1);
    expect(publicBatches[0]).toHaveLength(3);
    expect(publicBatches[0]).toEqual(
      expect.arrayContaining([FIXTURE.aliceSourceBlob, PUBLIC_BLOB, SECOND_PUBLIC_BLOB]),
    );
    expect(publicBatches[0]).not.toContain(SAVED_POST);
    expect(publicBatches[0]).not.toContain(EXTERNAL_PHOTO);
    expect(publicBatches[0]).not.toContain(FIXTURE.bobSourceBlob);

    const privateBatches = privateDeleteBatches();
    expect(privateBatches).toEqual([[PRIVATE_BLOB]]);

    expect(await readCell('SELECT count(*) FROM sources WHERE user_id = ?', [ALICE.id])).toBe(0);
    expect(await readCell('SELECT count(*) FROM sources WHERE user_id = ?', [BOB.id])).toBe(1);
  });

  it('deletes the private thumbnail a source meta names even when no attachment carries it', async () => {
    await setSourceMeta('src_alice_private', {
      massUpload: { thumbnailUrl: PRIVATE_THUMB },
      uploadInfo: { thumbnailPath: PRIVATE_THUMB },
    });

    const response = await route().DELETE();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });

    const privateBatches = privateDeleteBatches();
    expect(privateBatches).toHaveLength(1);
    expect(privateBatches[0]).toContain(PRIVATE_THUMB);
    expect(publicDeleteBatches()[0]).not.toContain(PRIVATE_THUMB);
    expect(await readCell('SELECT count(*) FROM sources WHERE user_id = ?', [ALICE.id])).toBe(0);
  });

  it('sweeps the caller\'s own import prefix so photos no row names are deleted too', async () => {
    process.env.TIKTOK_PRIVATE_BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_private_token';
    const alicePrefix = tikTokImportPrefix(ALICE.id);
    // Uploaded by an import that was cut off before it inserted its rows.
    const orphan = `https://travel-dream.private.blob.vercel-storage.com/${alicePrefix}7694185850497666335/1-a1b2c3.jpg`;
    (list as jest.Mock).mockResolvedValue({ blobs: [{ url: orphan }], hasMore: false });

    const response = await route().DELETE();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });

    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ prefix: alicePrefix, token: 'vercel_blob_rw_private_token' }));
    expect((list as jest.Mock).mock.calls[0][0].prefix).not.toBe(tikTokImportPrefix(BOB.id));
    expect(del).toHaveBeenCalledWith([orphan], { access: 'private', token: 'vercel_blob_rw_private_token' });
  });

  it('still reports success when the import sweep cannot reach the store', async () => {
    process.env.TIKTOK_PRIVATE_BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_private_token';
    (list as jest.Mock).mockRejectedValue(new Error('blob store unavailable'));

    const response = await route().DELETE();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });
    expect(warnings()).toContain('TikTok import sweep failed');
    expect(await readCell('SELECT count(*) FROM sources WHERE user_id = ?', [ALICE.id])).toBe(0);
  });

  it('keeps deleting the other store when one deletion fails', async () => {
    (del as jest.Mock).mockRejectedValue(new Error('blob store unavailable'));
    (deleteTikTokPrivateBlobs as jest.Mock).mockRejectedValue(new Error('TikTok private Blob storage is not configured'));

    const response = await route().DELETE();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });
    expect(privateDeleteBatches()).toEqual([[PRIVATE_BLOB]]);
    expect(await readCell('SELECT count(*) FROM sources WHERE user_id = ?', [ALICE.id])).toBe(0);

    const logged = warnings();
    expect(logged).toContain('Public blob cleanup failed (3 URLs)');
    expect(logged).toContain('Private TikTok blob cleanup failed (1 URLs)');
  });

  it('removes the caller\'s merge logs and dismissals and leaves the other tenant\'s, including a dismissal that names the caller\'s place', async () => {
    const { client } = require('@/db') as {
      client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> };
    };
    const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args });
    await exec('DELETE FROM merge_logs');
    await exec('DELETE FROM dismissed_duplicates');
    await exec(
      `INSERT INTO merge_logs (id, target_id, source_ids, confidence, performed_by, undone)
       VALUES (?, ?, ?, 0.9, 'user', 0), (?, ?, '[]', 0.9, 'user', 0)`,
      ['mrg_alice', FIXTURE.alicePlace, JSON.stringify([FIXTURE.bobPlace]), 'mrg_bob', FIXTURE.bobPlace],
    );
    await exec(
      `INSERT INTO dismissed_duplicates (id, user_id, place_id_1, place_id_2, reason)
       VALUES (?,?,?,?,?), (?,?,?,?,?), (?,?,?,?,?)`,
      [
        'dd_alice', ALICE.id, FIXTURE.alicePlace, 'plc_alice_gone', 'alice pair',
        'dd_alice_orphan', ALICE.id, 'plc_gone_1', 'plc_gone_2', 'orphan',
        'dd_bob_cross', BOB.id, FIXTURE.alicePlace, FIXTURE.bobPlace, 'bob names alice place',
      ],
    );

    const response = await route().DELETE();

    expect(response.status).toBe(200);
    expect(await readCell('SELECT count(*) FROM merge_logs WHERE id = ?', ['mrg_alice'])).toBe(0);
    expect(await readCell('SELECT count(*) FROM merge_logs WHERE id = ?', ['mrg_bob'])).toBe(1);
    expect(await readCell('SELECT source_ids FROM merge_logs WHERE id = ?', ['mrg_bob'])).toBe('[]');
    expect(await readCell('SELECT count(*) FROM dismissed_duplicates WHERE user_id = ?', [ALICE.id])).toBe(0);
    expect(await readCell('SELECT reason FROM dismissed_duplicates WHERE id = ?', ['dd_bob_cross'])).toBe('bob names alice place');
    expect(await readCell('SELECT count(*) FROM places WHERE user_id = ?', [ALICE.id])).toBe(0);
    expect(await readCell('SELECT count(*) FROM places WHERE id = ?', [FIXTURE.bobPlace])).toBe(1);
    expect(await readCell('SELECT note FROM places_to_collections WHERE collection_id = ?', [FIXTURE.bobCollection])).toBe(FIXTURE.bobCollectionNote);
    expect(await readCell('SELECT count(*) FROM places_to_collections WHERE collection_id = ?', [FIXTURE.aliceCollection])).toBe(0);
    expect(await readCell('SELECT count(*) FROM collections WHERE user_id = ?', [BOB.id])).toBe(1);
  });

  it('skips the private batch with a log line when the private store is not configured', async () => {
    (deleteTikTokPrivateBlobs as jest.Mock).mockResolvedValue({ status: 'skipped', reason: 'not_configured', count: 1 });

    const response = await route().DELETE();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });
    expect(warnings()).toContain('Skipped private TikTok blob cleanup (1 URLs): not_configured');
  });
});
