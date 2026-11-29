/** @jest-environment node */
import {
  ALICE,
  BOB,
  assertLocalDatabase,
  resetTenantFixture,
} from '../helpers/tenant-fixture';

import { getInboxLinkItems } from '@/lib/inbox-link-items';

type Exec = (query: { sql: string; args: unknown[] }) => Promise<unknown>;
function execute(sql: string, args: unknown[] = []): Promise<unknown> {
  const { client } = require('@/db') as { client: { execute: Exec } };
  return client.execute({ sql, args });
}

beforeAll(() => assertLocalDatabase());

beforeEach(async () => {
  await resetTenantFixture();
  const now = new Date().toISOString();
  for (const [id, userId, url, name] of [
    ['src_alice_social', ALICE.id, 'https://www.instagram.com/p/C8abcDEFghi/', 'Alice saved cafe'],
    ['src_bob_social', BOB.id, 'https://www.instagram.com/p/C8abcDEFghi/', 'Bob private cafe'],
  ]) {
    await execute(
      `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
       VALUES (?,?, 'url', ?, 'Caption', 'completed', ?, ?, ?)`,
      [id, userId, url, JSON.stringify({ platform: 'instagram', title: name, link: {
        originalUrl: url,
        canonicalUrl: url,
        platform: 'instagram',
        kind: 'instagram-post',
        needsResolution: false,
        resolution: { status: 'not-needed' },
        captionText: 'Hidden place in Lisbon',
        providers: [],
      } }), now, now],
    );
  }
  await execute('INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)', ['src_alice_social', 'plc_alice']);
  await execute('INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)', ['src_bob_social', 'plc_bob_secret']);
});

it('returns only the signed-in user link and its independently scoped places', async () => {
  const rows = await getInboxLinkItems(ALICE.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    id: 'src_alice_social',
    title: 'Alice saved cafe',
    hasHelpfulContext: true,
    places: [{ id: 'plc_alice', name: 'Alice Cafe', status: 'library' }],
  });
  expect(JSON.stringify(rows)).not.toContain('Bob');
});

it('hides the TikTok failure line while the queued read can still retry', async () => {
  const url = 'https://www.tiktok.com/@alicecreator/video/7694185850497666335';
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
    VALUES (?,?, 'url', ?, '', 'queued', ?, ?, ?)`,
    ['src_alice_tiktok_off', ALICE.id, url, JSON.stringify({ link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'tiktok',
      kind: 'tiktok-video',
      handle: 'alicecreator',
      postId: '7694185850497666335',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      details: { title: 'A Lisbon video' },
      providers: [{ provider: 'tiktok-page', status: 'empty', reason: 'disabled', fetchedAt: new Date().toISOString() }],
    } }), new Date().toISOString(), new Date().toISOString()],
  );

  const rows = await getInboxLinkItems(ALICE.id);
  const item = rows.find((row) => row.id === 'src_alice_tiktok_off');
  expect(item).toMatchObject({ hasHelpfulContext: true, processingStatus: 'queued', readerMessage: null });
});

it('shows the Instagram source status and asks for the caption when its reader is unavailable', async () => {
  const url = 'https://www.instagram.com/reel/C8abcDEFghi/';
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
     VALUES (?,?, 'url', ?, '', 'completed', ?, ?, ?)`,
    ['src_alice_instagram_off', ALICE.id, url, JSON.stringify({ link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'instagram',
      kind: 'instagram-reel',
      postId: 'C8abcDEFghi',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      details: {},
      providers: [{ provider: 'instagram-preview', status: 'empty', reason: 'disabled', fetchedAt: new Date().toISOString() }],
    } }), new Date().toISOString(), new Date().toISOString()],
  );

  const rows = await getInboxLinkItems(ALICE.id);
  expect(rows.find((row) => row.id === 'src_alice_instagram_off')).toMatchObject({
    platform: 'instagram',
    kind: 'instagram-reel',
    readerMessage: 'Could not read Instagram. Add the caption below to try again.',
  });
});

it.each(['transient', 'throttled', 'safety_unavailable'])(
  'hides the Instagram failure line while a %s read is still deferred',
  async (reason) => {
    const url = 'https://www.instagram.com/reel/C8abcDEFghi/';
    const id = `src_alice_instagram_${reason}`;
    const now = new Date().toISOString();
    await execute(
      `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
       VALUES (?,?, 'url', ?, '', 'queued', ?, ?, ?)`,
      [id, ALICE.id, url, JSON.stringify({ link: {
        originalUrl: url,
        canonicalUrl: url,
        platform: 'instagram',
        kind: 'instagram-reel',
        postId: 'C8abcDEFghi',
        needsResolution: false,
        resolution: { status: 'not-needed' },
        details: {},
        providers: [{ provider: 'instagram-preview', status: 'empty', reason, fetchedAt: now }],
      } }), now, now],
    );

    const rows = await getInboxLinkItems(ALICE.id);
    expect(rows.find((row) => row.id === id)).toMatchObject({
      platform: 'instagram',
      processingStatus: 'queued',
      readerMessage: null,
    });
  },
);

it('says an Instagram post is no longer available instead of asking for its caption', async () => {
  const url = 'https://www.instagram.com/reel/C8abcDEFghi/';
  const now = new Date().toISOString();
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
     VALUES (?,?, 'url', ?, '', 'completed', ?, ?, ?)`,
    ['src_alice_instagram_gone', ALICE.id, url, JSON.stringify({ link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'instagram',
      kind: 'instagram-reel',
      postId: 'C8abcDEFghi',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      details: {},
      providers: [{ provider: 'instagram-preview', status: 'empty', reason: 'gone', fetchedAt: now }],
    } }), now, now],
  );

  const rows = await getInboxLinkItems(ALICE.id);
  expect(rows.find((row) => row.id === 'src_alice_instagram_gone')).toMatchObject({
    platform: 'instagram',
    readerMessage: "Couldn't read Instagram because the post is no longer available.",
  });
});

it('asks for the caption when an Instagram share link could not reach its post', async () => {
  const url = 'https://www.instagram.com/share/reel/BAMyqDSZOKl/';
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
     VALUES (?,?, 'url', ?, '', 'completed', ?, ?, ?)`,
    ['src_alice_instagram_share', ALICE.id, url, JSON.stringify({ link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'instagram',
      kind: 'instagram-share',
      needsResolution: true,
      resolution: { status: 'unresolved', error: 'disabled' },
      providers: [],
    } }), new Date().toISOString(), new Date().toISOString()],
  );

  const rows = await getInboxLinkItems(ALICE.id);
  expect(rows.find((row) => row.id === 'src_alice_instagram_share')).toMatchObject({
    kind: 'instagram-share',
    resolutionStatus: 'unresolved',
    readerMessage: 'Could not read Instagram. Add the caption below to try again.',
  });
});

it('surfaces the content kind the page reader detected for a carousel post', async () => {
  const url = 'https://www.tiktok.com/@alicecreator/video/7694185850497666335';
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
     VALUES (?,?, 'url', ?, '', 'completed', ?, ?, ?)`,
    ['src_alice_tiktok_photo', ALICE.id, url, JSON.stringify({ link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'tiktok',
      kind: 'tiktok-video',
      handle: 'alicecreator',
      postId: '7694185850497666335',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      details: { contentKind: 'photo', title: 'A photo walk' },
      providers: [{ provider: 'tiktok-page', status: 'ok', details: { contentKind: 'photo' }, fetchedAt: new Date().toISOString() }],
    } }), new Date().toISOString(), new Date().toISOString()],
  );

  const rows = await getInboxLinkItems(ALICE.id);
  const item = rows.find((row) => row.id === 'src_alice_tiktok_photo');
  expect(item).toMatchObject({ kind: 'tiktok-video', contentKind: 'photo' });
});

it('shows paste-caption and add-photos guidance after a blocked TikTok read', async () => {
  const url = 'https://www.tiktok.com/@alicecreator/video/7694185850497666335';
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
     VALUES (?,?, 'url', ?, 'Social link', 'completed', ?, ?, ?)`,
    ['src_alice_tiktok_blocked', ALICE.id, url, JSON.stringify({ link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'tiktok',
      kind: 'tiktok-video',
      handle: 'alicecreator',
      postId: '7694185850497666335',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      providers: [{ provider: 'tiktok-page', status: 'empty', reason: 'blocked', fetchedAt: new Date().toISOString() }],
    } }), new Date().toISOString(), new Date().toISOString()],
  );

  const rows = await getInboxLinkItems(ALICE.id);
  const item = rows.find((row) => row.id === 'src_alice_tiktok_blocked');
  expect(item).toMatchObject({ readerMessage: "Couldn't read TikTok right now." });
});

it('carries when a photo import was requested so the Inbox can offer a stale one again', async () => {
  const requestedAt = '2026-10-20T12:00:00.000Z';
  const url = 'https://www.tiktok.com/@creator/video/7694185850497666335';
  const now = new Date().toISOString();
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
     VALUES (?,?, 'url', ?, 'Caption', 'completed', ?, ?, ?)`,
    ['src_alice_carousel', ALICE.id, url, JSON.stringify({ platform: 'tiktok', link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'tiktok',
      kind: 'tiktok-video',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      details: { contentKind: 'photo' },
      providers: [],
      tiktokPhotoImport: { status: 'importing', requestedAt },
    } }), now, now],
  );

  const rows = await getInboxLinkItems(ALICE.id);
  expect(rows.find((row) => row.id === 'src_alice_carousel')).toMatchObject({
    contentKind: 'photo',
    photoImportStatus: 'importing',
    photoImportRequestedAt: requestedAt,
  });
});

it('counts only completed imported photos as read', async () => {
  const url = 'https://www.tiktok.com/@creator/video/7694185850497666335';
  const now = new Date().toISOString();
  await execute(
    `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
     VALUES (?,?, 'url', ?, 'Caption', 'completed', ?, ?, ?)`,
    ['src_alice_carousel_read', ALICE.id, url, JSON.stringify({ platform: 'tiktok', link: {
      originalUrl: url,
      canonicalUrl: url,
      platform: 'tiktok',
      kind: 'tiktok-video',
      needsResolution: false,
      resolution: { status: 'not-needed' },
      details: { contentKind: 'photo' },
      providers: [],
      tiktokPhotoImport: { status: 'imported', requestedAt: now, sourceIds: ['src_photo_done', 'src_photo_failed'] },
    } }), now, now],
  );
  for (const [id, status] of [['src_photo_done', 'completed'], ['src_photo_failed', 'failed']] as const) {
    await execute(
      `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
       VALUES (?,?, 'screenshot', ?, '', ?, ?, ?, ?)`,
      [id, ALICE.id, `https://private.blob.test/${id}.jpg`, status, JSON.stringify({ tiktokPhotoImport: { postUrl: url } }), now, now],
    );
  }

  const rows = await getInboxLinkItems(ALICE.id);
  expect(rows.find((row) => row.id === 'src_alice_carousel_read')).toMatchObject({
    photoReadCompleted: 1,
    photoReadFailed: 1,
    photoReadTotal: 2,
  });
});
