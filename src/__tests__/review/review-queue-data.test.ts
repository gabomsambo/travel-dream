/** @jest-environment node */
import { ALICE, BOB, assertLocalDatabase, resetTenantFixture } from '../helpers/tenant-fixture'
import { suggestBatchTrip } from '@/lib/review-group'
import { loadReviewPostcard, loadReviewQueue } from '@/lib/review-queue'

type Exec = (query: { sql: string; args: unknown[] }) => Promise<unknown>

function dbExec(): Exec {
  const { client } = require('@/db') as { client: { execute: Exec } }
  return (query) => client.execute(query)
}

describe('loadReviewQueue with real SQLite data', () => {
  beforeAll(async () => {
    assertLocalDatabase()
    await resetTenantFixture()

    const execute = dbExec()
    const run = (sql: string, args: unknown[] = []) => execute({ sql, args })

    await run(
      `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ['src_alice_old', ALICE.id, 'screenshot', 'https://example.test/alice-old.jpg', 'completed',
       JSON.stringify({ uploadInfo: { originalName: 'old-list.jpg' } }), '2026-10-18T10:00:00.000Z', '2026-10-18T10:00:00.000Z']
    )
    await run(
      `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ['src_alice_new', ALICE.id, 'screenshot', 'https://example.test/alice-new.jpg', 'completed',
       JSON.stringify({ uploadInfo: { originalName: 'new-list.jpg' } }), '2026-10-18T12:00:00.000Z', '2026-10-18T12:00:00.000Z']
    )

    for (const [id, name, createdAt] of [
      ['plc_alice_new_1', 'First in new screenshot', '2026-10-18T12:00:01.000Z'],
      ['plc_alice_new_2', 'Second in new screenshot', '2026-10-18T12:00:02.000Z'],
      ['plc_alice_old_1', 'Place in old screenshot', '2026-10-18T10:00:01.000Z'],
    ]) {
      await run(
        `INSERT INTO places (id,user_id,name,kind,status,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?)`,
        [id, ALICE.id, name, 'cafe', 'inbox', createdAt, createdAt]
      )
    }
    await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_alice_new', 'plc_alice_new_1'])
    await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_alice_new', 'plc_alice_new_2'])
    await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_alice_new', 'plc_alice'])
    await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_alice_new', 'plc_bob_secret'])
    await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_alice_old', 'plc_alice_old_1'])
    await run(
      `INSERT INTO attachments (id,place_id,type,uri,filename,is_primary) VALUES (?,?,?,?,?,?)`,
      ['att_new_1', 'plc_alice_new_1', 'photo', 'https://example.test/alice-new.jpg', 'new-list.jpg', 1],
    )
    await run(
      `INSERT INTO attachments (id,place_id,type,uri,filename,is_primary,created_at) VALUES (?,?,?,?,?,?,?)`,
      ['att_new_1_extra', 'plc_alice_new_1', 'photo', 'https://example.test/breakfast-extra.jpg', 'extra.jpg', 0, '2026-10-18T12:00:05.000Z'],
    )
    await run(
      `INSERT INTO attachments (id,place_id,type,uri,filename,is_primary) VALUES (?,?,?,?,?,?)`,
      ['att_new_2_shot', 'plc_alice_new_2', 'photo', 'https://example.test/alice-new.jpg', 'new-list.jpg', 0],
    )
    await run(
      `INSERT INTO attachments (id,place_id,type,uri,filename,is_primary) VALUES (?,?,?,?,?,?)`,
      ['att_new_2_real', 'plc_alice_new_2', 'photo', 'https://example.test/gails-real.jpg', 'gails.jpg', 1],
    )
    await run(
      `INSERT INTO attachments (id,place_id,type,uri,filename,is_primary) VALUES (?,?,?,?,?,?)`,
      ['att_old_1', 'plc_alice_old_1', 'photo', 'https://example.test/alice-old.jpg', 'old-list.jpg', 1],
    )

    await run(`UPDATE places SET status = 'inbox' WHERE id = ?`, ['plc_bob_secret'])
    await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_bob_1', 'plc_bob_secret'])
  })

  it('keeps screenshots together in deterministic order and returns only the caller tenant', async () => {
    const queue = await loadReviewQueue(ALICE.id)

    expect(queue.entries.map((entry) => entry.placeId)).toEqual([
      'plc_alice_new_1',
      'plc_alice_new_2',
      'plc_alice_old_1',
    ])
    expect(queue.entries.map((entry) => entry.screenshotUrl)).toEqual([
      'https://example.test/alice-new.jpg',
      'https://example.test/alice-new.jpg',
      'https://example.test/alice-old.jpg',
    ])
    expect(queue.entries[0]).toMatchObject({
      screenshotUrl: 'https://example.test/alice-new.jpg',
      screenshotName: 'new-list.jpg',
      uploadLabel: 'new-list.jpg',
    })
    expect(queue.entries.every((entry) => entry.userId === ALICE.id && !('source' in entry))).toBe(true)
    expect(queue.entries.some((entry) => entry.userId === BOB.id)).toBe(false)
    expect(queue.postcard?.place.id).toBe('plc_alice_new_1')
    expect(queue.postcard?.place.sources.map((source) => source.id)).toEqual(['src_alice_new'])
    const photos = queue.postcard?.place.attachments.filter((attachment) => attachment.type === 'photo') ?? []
    expect(photos.map((photo) => photo.uri)).toEqual(expect.arrayContaining([
      'https://example.test/alice-new.jpg',
      'https://example.test/breakfast-extra.jpg',
    ]))
    expect(photos.find((photo) => photo.isPrimary === 1)?.uri).toBe('https://example.test/alice-new.jpg')
    expect(queue.postcard?.screenshot).toMatchObject({
      sourceId: 'src_alice_new',
      url: 'https://example.test/alice-new.jpg',
      name: 'new-list.jpg',
      softCover: true,
    })
    expect(queue.postcard?.screenshot?.siblings.map((sibling) => sibling.placeId)).toEqual([
      'plc_alice_new_1',
      'plc_alice_new_2',
      'plc_alice',
    ])
    expect(JSON.stringify(queue.postcard?.screenshot)).not.toContain('Bob')
    expect(JSON.stringify(queue.postcard?.screenshot)).not.toContain('plc_bob')
    expect(queue.postcard?.alsoIn).toEqual([])
    expect(queue.trips.map((trip) => trip.id)).toEqual(['col_alice'])
  })

  it('labels an imported TikTok photo with the post title, not its generated filename', async () => {
    const execute = dbExec()
    const run = (sql: string, args: unknown[] = []) => execute({ sql, args })
    const createdAt = '2026-10-17T09:00:00.000Z'
    try {
      await run(
        `INSERT INTO places (id,user_id,name,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
        ['plc_alice_tiktok_photo', ALICE.id, 'Ajuda Botanical Garden', 'park', 'inbox', createdAt, createdAt],
      )
      await run(
        `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
        ['src_alice_tiktok_photo', ALICE.id, 'screenshot', 'https://private.example.test/slide-1.jpg', 'completed',
         JSON.stringify({
           title: 'Ajuda garden walk',
           tiktokPhotoImport: { postId: 'post-1', postUrl: 'https://www.tiktok.com/@creator/video/post-1', handle: 'creator', index: 0 },
           uploadInfo: { originalName: '@creator-post-1-1.jpg' },
         }), createdAt, createdAt],
      )
      await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_alice_tiktok_photo', 'plc_alice_tiktok_photo'])

      const queue = await loadReviewQueue(ALICE.id, 'plc_alice_tiktok_photo')
      const entry = queue.entries.find((item) => item.placeId === 'plc_alice_tiktok_photo')
      expect(entry).toMatchObject({
        screenshotName: 'Ajuda garden walk',
        uploadLabel: 'Ajuda garden walk',
        evidenceLabel: 'From this TikTok post',
        isLinkSource: false,
      })
      expect(queue.postcard?.screenshot?.name).toBe('Ajuda garden walk')
    } finally {
      await run(`DELETE FROM sources_to_places WHERE source_id = ?`, ['src_alice_tiktok_photo'])
      await run(`DELETE FROM sources WHERE id = ?`, ['src_alice_tiktok_photo'])
      await run(`DELETE FROM places WHERE id = ?`, ['plc_alice_tiktok_photo'])
    }
  })

  it('keeps OCR text and extraction caches off the queue payload', async () => {
    const execute = dbExec()
    await execute({
      sql: `UPDATE sources SET ocr_text = ?, meta = json_set(COALESCE(meta, '{}'), '$.massUpload.extraction', json(?)) WHERE id = ?`,
      args: ['ocr-secret-body', JSON.stringify({ name: 'secret-gemini-place' }), 'src_alice_new'],
    })

    const queue = await loadReviewQueue(ALICE.id)
    const payload = JSON.stringify(queue.entries)

    expect(payload).not.toContain('ocr-secret-body')
    expect(payload).not.toContain('secret-gemini-place')
    expect(JSON.stringify(queue.postcard?.screenshot)).not.toContain('ocr-secret-body')
    expect(JSON.stringify(queue.postcard?.screenshot)).not.toContain('secret-gemini-place')
    expect(queue.entries[0]).toMatchObject({
      screenshotName: 'new-list.jpg',
      uploadLabel: 'new-list.jpg',
    })
    expect(queue.postcard?.place.id).toBe('plc_alice_new_1')
  })

  it('loads relations for the requested place and not once per inbox row', async () => {
    const { client } = require('@/db') as {
      client: { execute: (query: unknown) => Promise<unknown> }
    }
    const original = client.execute.bind(client)
    let queries = 0
    client.execute = (query: unknown) => {
      queries += 1
      return original(query)
    }
    try {
      queries = 0
      const focused = await loadReviewQueue(ALICE.id, 'plc_alice_old_1')
      expect(focused.entries.map((entry) => entry.placeId)).toEqual([
        'plc_alice_new_1',
        'plc_alice_new_2',
        'plc_alice_old_1',
      ])
      expect(focused.postcard?.place.id).toBe('plc_alice_old_1')
      expect(focused.postcard?.place.sources.map((source) => source.id)).toEqual(['src_alice_old'])
      expect(focused.entries.every((entry) => !('alsoIn' in entry) && !('place' in entry))).toBe(true)
      // A per-place relations load is about six statements, so three inbox rows
      // would clear this. The list itself stays a handful of scoped reads.
      expect(queries).toBeGreaterThan(0)
      expect(queries).toBeLessThanOrEqual(16)
    } finally {
      client.execute = original
    }
  })

  it('treats a shared screenshot as a soft cover only when that file is the cover', async () => {
    const withOwnPhoto = await loadReviewPostcard(ALICE.id, 'plc_alice_new_2')
    expect(withOwnPhoto?.screenshot?.softCover).toBe(false)
    expect(withOwnPhoto?.screenshot?.siblings.map((sibling) => sibling.name)).not.toContain('Bob Secret Hideaway')

    const alone = await loadReviewPostcard(ALICE.id, 'plc_alice_old_1')
    expect(alone?.screenshot?.softCover).toBe(false)
    expect(alone?.screenshot?.siblings).toEqual([
      expect.objectContaining({ placeId: 'plc_alice_old_1', name: 'Place in old screenshot' }),
    ])
  })

  it('walks an older upload of P1 and P2 without the newest upload P3', async () => {
    const execute = dbExec()
    const run = (sql: string, args: unknown[] = []) => execute({ sql, args })
    const olderAt = '2026-10-01T10:00:00.000Z'
    const newerAt = '2026-10-02T12:00:00.000Z'
    try {
      await run(
        `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
        ['src_scope_older', ALICE.id, 'screenshot', 'https://example.test/older.jpg', 'completed',
         JSON.stringify({ uploadInfo: { sessionId: 'session_scope_older', originalName: 'older.jpg' } }),
         olderAt, olderAt]
      )
      await run(
        `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
        ['src_scope_newer', ALICE.id, 'screenshot', 'https://example.test/newer.jpg', 'completed',
         JSON.stringify({ uploadInfo: { sessionId: 'session_scope_newer', originalName: 'newer.jpg' } }),
         newerAt, newerAt]
      )
      for (const [id, name, createdAt] of [
        ['plc_scope_p1', 'Older place one', '2026-10-01T10:00:01.000Z'],
        ['plc_scope_p2', 'Older place two', '2026-10-01T10:00:02.000Z'],
        ['plc_scope_p3', 'Newest place', '2026-10-02T12:00:01.000Z'],
      ]) {
        await run(
          `INSERT INTO places (id,user_id,name,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
          [id, ALICE.id, name, 'cafe', 'inbox', createdAt, createdAt]
        )
      }
      await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_scope_older', 'plc_scope_p1'])
      await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_scope_older', 'plc_scope_p2'])
      await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_scope_newer', 'plc_scope_p3'])

      const older = await loadReviewQueue(ALICE.id, 'plc_scope_p1', 'session_scope_older')
      expect(older.entries.map((entry) => entry.placeId)).toEqual(['plc_scope_p1', 'plc_scope_p2'])
      expect(older.postcard?.place.id).toBe('plc_scope_p1')

      const olderFromSecond = await loadReviewQueue(ALICE.id, 'plc_scope_p2', 'session_scope_older')
      expect(olderFromSecond.entries.map((entry) => entry.placeId)).toEqual(['plc_scope_p1', 'plc_scope_p2'])
      expect(olderFromSecond.postcard?.place.id).toBe('plc_scope_p2')

      const newest = await loadReviewQueue(ALICE.id, 'plc_scope_p3', 'session_scope_newer')
      expect(newest.entries.map((entry) => entry.placeId)).toEqual(['plc_scope_p3'])
      expect(newest.postcard?.place.id).toBe('plc_scope_p3')

      const deepLink = await loadReviewQueue(ALICE.id, 'plc_scope_p1')
      expect(deepLink.postcard?.place.id).toBe('plc_scope_p1')
      expect(deepLink.entries.map((entry) => entry.placeId)).toEqual(expect.arrayContaining([
        'plc_scope_p1',
        'plc_scope_p2',
        'plc_scope_p3',
      ]))
      expect(deepLink.entries.length).toBeGreaterThan(3)
    } finally {
      await run(`DELETE FROM sources_to_places WHERE source_id IN (?,?)`, ['src_scope_older', 'src_scope_newer'])
      await run(`DELETE FROM places WHERE id IN (?,?,?)`, ['plc_scope_p1', 'plc_scope_p2', 'plc_scope_p3'])
      await run(`DELETE FROM sources WHERE id IN (?,?)`, ['src_scope_older', 'src_scope_newer'])
    }
  })

  it('orders and labels a scoped place from that upload’s screenshot when a later upload also links it', async () => {
    const execute = dbExec()
    const run = (sql: string, args: unknown[] = []) => execute({ sql, args })
    const olderShot = '2026-09-01T10:00:00.000Z'
    const newerShot = '2026-09-01T11:00:00.000Z'
    const laterLink = '2026-09-02T15:00:00.000Z'
    try {
      await run(
        `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
        ['src_cross_a1', ALICE.id, 'screenshot', 'https://example.test/cross-a1.jpg', 'completed',
         JSON.stringify({ uploadInfo: { sessionId: 'session_cross_a', originalName: 'a1.jpg' } }),
         olderShot, olderShot]
      )
      await run(
        `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
        ['src_cross_a2', ALICE.id, 'screenshot', 'https://example.test/cross-a2.jpg', 'completed',
         JSON.stringify({ uploadInfo: { sessionId: 'session_cross_a', originalName: 'a2.jpg' } }),
         newerShot, newerShot]
      )
      await run(
        `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
        ['src_cross_b', ALICE.id, 'screenshot', 'https://example.test/cross-b.jpg', 'completed',
         JSON.stringify({ uploadInfo: { sessionId: 'session_cross_b', originalName: 'later.jpg' } }),
         laterLink, laterLink]
      )
      for (const [id, name, createdAt] of [
        ['plc_cross_p1', 'Linked again later', '2026-09-01T10:00:01.000Z'],
        ['plc_cross_p2', 'Only on the first upload', '2026-09-01T11:00:01.000Z'],
      ]) {
        await run(
          `INSERT INTO places (id,user_id,name,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
          [id, ALICE.id, name, 'cafe', 'inbox', createdAt, createdAt]
        )
      }
      await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_cross_a1', 'plc_cross_p1'])
      await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_cross_a2', 'plc_cross_p2'])
      await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_cross_b', 'plc_cross_p1'])

      const scoped = await loadReviewQueue(ALICE.id, 'plc_cross_p1', 'session_cross_a')
      expect(scoped.entries.map((entry) => entry.placeId)).toEqual(['plc_cross_p2', 'plc_cross_p1'])
      expect(scoped.entries.map((entry) => entry.screenshotUrl)).toEqual([
        'https://example.test/cross-a2.jpg',
        'https://example.test/cross-a1.jpg',
      ])
      expect(scoped.entries[1]).toMatchObject({
        screenshotName: 'a1.jpg',
        uploadLabel: 'a1.jpg',
      })
      expect(scoped.postcard?.place.id).toBe('plc_cross_p1')

      const wholeInbox = await loadReviewQueue(ALICE.id, 'plc_cross_p1')
      expect(wholeInbox.entries.find((entry) => entry.placeId === 'plc_cross_p1')).toMatchObject({
        screenshotUrl: 'https://example.test/cross-b.jpg',
        screenshotName: 'later.jpg',
        uploadLabel: 'later.jpg',
      })
    } finally {
      await run(`DELETE FROM sources_to_places WHERE source_id IN (?,?,?)`, ['src_cross_a1', 'src_cross_a2', 'src_cross_b'])
      await run(`DELETE FROM places WHERE id IN (?,?)`, ['plc_cross_p1', 'plc_cross_p2'])
      await run(`DELETE FROM sources WHERE id IN (?,?,?)`, ['src_cross_a1', 'src_cross_a2', 'src_cross_b'])
    }
  })

  it('orders a screenshot by the cached extraction and keeps the rest of that cache off the queue', async () => {
    const execute = dbExec()
    await execute({
      sql: `UPDATE places SET description = ?, city = ?, coords = ? WHERE id = ?`,
      args: ["King's Road pancakes", 'London', JSON.stringify({ lat: 51.48, lon: -0.17 }), 'plc_alice_new_2'],
    })
    await execute({
      sql: `UPDATE places SET coords = ?, city = ? WHERE id = ?`,
      args: [JSON.stringify({ lat: 0, lon: 0 }), 'London', 'plc_alice_new_1'],
    })
    await execute({
      sql: `UPDATE sources SET meta = json_set(COALESCE(meta, '{}'), '$.massUpload.extraction', json(?)) WHERE id = ?`,
      args: [JSON.stringify({
        places: [
          { name: 'Second in new screenshot', description: 'do-not-leak-caption' },
          { name: 'First in new screenshot' },
        ],
        rawResponse: 'do-not-leak-raw',
      }), 'src_alice_new'],
    })
    await execute({
      sql: `UPDATE places SET city = ? WHERE id = ?`,
      args: ['London', 'plc_alice'],
    })
    await execute({
      sql: `INSERT INTO collections (id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)`,
      args: ['col_london', ALICE.id, 'London long weekend', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'],
    })
    await execute({
      sql: `INSERT INTO places_to_collections (place_id,collection_id,order_index,is_pinned) VALUES (?,?,?,?)`,
      args: ['plc_alice', 'col_london', 0, 0],
    })

    const queue = await loadReviewQueue(ALICE.id)
    expect(queue.entries.map((entry) => entry.placeId)).toEqual([
      'plc_alice_new_2',
      'plc_alice_new_1',
      'plc_alice_old_1',
    ])
    expect(queue.entries[0]).toMatchObject({
      sourceId: 'src_alice_new',
      kind: 'cafe',
      city: 'London',
      quote: "King's Road pancakes",
      hasPin: true,
    })
    expect(queue.entries[1]).toMatchObject({ hasPin: false, city: 'London' })
    expect(queue.entries[0].sourceId).toBe(queue.entries[1].sourceId)
    const payload = JSON.stringify(queue.entries) + JSON.stringify(queue.postcard?.screenshot)
    expect(payload).not.toContain('do-not-leak')
    expect(payload).not.toContain('rawResponse')
    expect(queue.postcard?.screenshot?.siblings.map((sibling) => sibling.placeId)).toEqual([
      'plc_alice_new_2',
      'plc_alice_new_1',
      'plc_alice',
    ])

    const london = queue.trips.find((trip) => trip.id === 'col_london')
    expect(london).toMatchObject({ name: 'London long weekend', cities: ['London'] })
    expect(queue.trips.map((trip) => trip.id)).not.toContain('col_bob')
    expect(JSON.stringify(queue.trips)).not.toContain('Bob')
  })

  it('does not expose a URL source page link as screenshot evidence', async () => {
    const execute = dbExec()
    const run = (sql: string, args: unknown[] = []) => execute({ sql, args })
    const socialUrl = 'https://www.tiktok.com/@creator/video/7123456789012345678'
    const createdAt = '2026-10-21T09:00:00.000Z'

    await run(
      `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ['src_alice_link', ALICE.id, 'url', socialUrl, 'completed',
       JSON.stringify({
         link: { platform: 'tiktok', kind: 'video', originalUrl: socialUrl, postId: '7123456789012345678' },
         uploadInfo: { originalName: 'tiktok-share' },
       }), createdAt, createdAt],
    )
    await run(
      `INSERT INTO places (id,user_id,name,kind,status,description,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ['plc_alice_link', ALICE.id, 'Ajuda viewpoint', 'viewpoint', 'inbox',
       'Sunset from Ajuda', createdAt, createdAt],
    )
    await run(`INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)`, ['src_alice_link', 'plc_alice_link'])

    try {
      const queue = await loadReviewQueue(ALICE.id, 'plc_alice_link')
      const entry = queue.entries.find((row) => row.placeId === 'plc_alice_link')
      expect(entry).toMatchObject({
        placeId: 'plc_alice_link',
        sourceId: 'src_alice_link',
        screenshotUrl: null,
        screenshotName: null,
        screenshotCreatedAt: null,
        evidenceLabel: 'From this TikTok post',
        isLinkSource: true,
      })
      expect(JSON.stringify(entry)).not.toContain(socialUrl)
      expect(queue.postcard?.place.id).toBe('plc_alice_link')
      expect(queue.postcard?.place.sources.map((source) => source.id)).toEqual(['src_alice_link'])
      expect(queue.postcard?.place.sources[0]).toMatchObject({ type: 'url', uri: socialUrl })
      expect(queue.postcard?.screenshot).toBeNull()
    } finally {
      await run(`DELETE FROM sources_to_places WHERE source_id = ?`, ['src_alice_link'])
      await run(`DELETE FROM places WHERE id = ?`, ['plc_alice_link'])
      await run(`DELETE FROM sources WHERE id = ?`, ['src_alice_link'])
    }
  })

  it('ranks a batch trip by how many places it already holds in the city', async () => {
    const execute = dbExec()
    const now = '2026-10-20T00:00:00.000Z'
    const insertPlace = (id: string, name: string, city: string) => execute({
      sql: `INSERT INTO places (id,user_id,name,kind,status,city,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      args: [id, ALICE.id, name, 'cafe', 'library', city, now, now],
    })
    const insertTrip = (id: string, name: string) => execute({
      sql: `INSERT INTO collections (id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)`,
      args: [id, ALICE.id, name, now, now],
    })
    const link = (placeId: string, collectionId: string, order: number) => execute({
      sql: `INSERT INTO places_to_collections (place_id,collection_id,order_index,is_pinned) VALUES (?,?,?,?)`,
      args: [placeId, collectionId, order, 0],
    })

    await insertPlace('plc_rank_one', 'One London', 'London')
    await insertPlace('plc_rank_a', 'London A', 'London')
    await insertPlace('plc_rank_b', 'London B', 'London')
    await insertPlace('plc_rank_c', 'London C', 'London')
    await insertPlace('plc_rank_mix_1', 'Mixed upper', 'London')
    await insertPlace('plc_rank_mix_2', 'Mixed lower', 'london')
    await insertPlace('plc_rank_case_a', 'Cased A', 'London')
    await insertPlace('plc_rank_case_b', 'Cased B', 'London')
    await insertPlace('plc_rank_case_c', 'Cased C', 'London')
    await insertTrip('col_rank_weekend', 'London long weekend')
    await insertTrip('col_rank_many', 'Spring notes')
    await insertTrip('col_rank_mixed', 'Aaa mixed')
    await insertTrip('col_rank_same', 'Zzz same')
    await link('plc_rank_one', 'col_rank_weekend', 0)
    await link('plc_rank_a', 'col_rank_many', 0)
    await link('plc_rank_b', 'col_rank_many', 1)
    await link('plc_rank_c', 'col_rank_many', 2)
    await link('plc_rank_mix_1', 'col_rank_mixed', 0)
    await link('plc_rank_mix_2', 'col_rank_mixed', 1)
    await link('plc_rank_case_a', 'col_rank_same', 0)
    await link('plc_rank_case_b', 'col_rank_same', 1)
    await link('plc_rank_case_c', 'col_rank_same', 2)

    const queue = await loadReviewQueue(ALICE.id)
    const candidate = (id: string) => {
      const trip = queue.trips.find((item) => item.id === id)
      if (!trip) throw new Error(`missing trip ${id}`)
      return { id: trip.id, name: trip.name, cities: trip.cities }
    }
    const weekend = candidate('col_rank_weekend')
    const many = candidate('col_rank_many')
    const mixed = candidate('col_rank_mixed')
    const same = candidate('col_rank_same')

    expect(many.cities.filter((city) => city.trim().toLowerCase() === 'london')).toHaveLength(3)
    expect(weekend.cities).toEqual(['London'])
    expect(suggestBatchTrip([weekend, many], ['London'])).toBe('col_rank_many')

    expect(mixed.cities).toEqual(expect.arrayContaining(['London', 'london']))
    expect(mixed.cities).toHaveLength(2)
    expect(same.cities.filter((city) => city.trim().toLowerCase() === 'london')).toHaveLength(3)
    expect(suggestBatchTrip([mixed, same], ['London'])).toBe('col_rank_same')
  })
})
