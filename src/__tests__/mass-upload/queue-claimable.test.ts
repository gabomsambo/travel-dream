/**
 * @jest-environment node
 *
 * "How much work is there" has to mean "how much work can anyone actually take".
 * When every queued source is serving its retry backoff, a run claims nothing —
 * so if the counters still reported that work, the process route would chain and
 * the dispatcher would spawn workers that do nothing, over and over, for the
 * whole backoff window.
 *
 * These run against a real in-memory libSQL database with the checked-in
 * migrations applied, so the backoff predicate is exercised as SQL rather than
 * asserted as a string.
 */

jest.mock('@/db', () => ({
  get db() {
    if (!testDb) throw new Error('test database not initialised');
    return testDb;
  },
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { eq } from 'drizzle-orm';
import * as schema from '@/db/schema';
import { sourcesCurrentSchema } from '@/db/schema/sources-current';
import { getQueueDepth, getQueueStats } from '@/lib/db-queries';
import { claimNextQueuedSource, completeSource, recordSourceDeferral } from '@/lib/db-mutations';
import { dispatchProcessors } from '@/lib/mass-upload/dispatch';
import { QUEUE_CONFIG } from '@/lib/mass-upload/queue-config';

let testDb: ReturnType<typeof drizzle> | null = null;
let client: Client;

const MIGRATIONS_DIR = join(process.cwd(), 'src/db/migrations');

async function applyMigrations(): Promise<void> {
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8')
  ) as { entries: Array<{ tag: string }> };

  for (const entry of journal.entries) {
    const file = readFileSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
    for (const statement of file.split('--> statement-breakpoint')) {
      const trimmed = statement.trim();
      if (trimmed) await client.execute(trimmed);
    }
  }
}

async function createUser(id: string): Promise<void> {
  await client.execute(
    `INSERT OR IGNORE INTO users (id, email, created_at, updated_at) VALUES ('${id}', '${id}@example.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
  );
}

async function queueSource(
  id: string,
  nextAttemptAt: string | null,
  userId = 'user_queue',
  createdAt = new Date().toISOString()
): Promise<void> {
  await testDb!.insert(sourcesCurrentSchema).values({
    id,
    userId,
    type: 'screenshot',
    uri: `https://store.public.blob.vercel-storage.com/${id}.jpg`,
    processingStatus: 'queued',
    nextAttemptAt,
    createdAt,
    updatedAt: createdAt,
  });
}

const inTheFuture = () => new Date(Date.now() + 5 * 60_000).toISOString();
const inThePast = () => new Date(Date.now() - 1_000).toISOString();
const leaseCutoff = () => new Date(Date.now() - QUEUE_CONFIG.leaseTtlMs).toISOString();

beforeAll(async () => {
  client = createClient({ url: ':memory:' });
  await applyMigrations();
  await client.execute(
    `INSERT INTO users (id, email, created_at, updated_at) VALUES ('user_queue', 'queue@example.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
  );
  await client.execute(
    `INSERT INTO users (id, email, created_at, updated_at) VALUES ('user_queue_2', 'queue2@example.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
  );
  testDb = drizzle(client, { schema });
});

afterAll(() => {
  client?.close();
});

beforeEach(async () => {
  await client.execute('DELETE FROM sources');
  jest.clearAllMocks();
  process.env.CRON_SECRET = 'test-cron-secret';
  process.env.MASS_UPLOAD_BASE_URL = 'https://example.test';
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 202,
    arrayBuffer: async () => new ArrayBuffer(0),
  }) as unknown as typeof fetch;
});

describe('a queue where everything is backing off', () => {
  it('reports no remaining work and spawns no workers', async () => {
    await queueSource('src_a', inTheFuture());
    await queueSource('src_b', inTheFuture());
    await queueSource('src_c', inTheFuture());

    expect(await getQueueDepth()).toBe(0);
    expect((await getQueueStats(leaseCutoff())).queued).toBe(0);

    const dispatch = await dispatchProcessors('worker-chain', 'replace');

    expect(dispatch.desiredWorkers).toBe(0);
    expect(dispatch.spawned).toBe(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('hands nothing out, and does not mistake the wait for contention', async () => {
    await queueSource('src_a', inTheFuture());

    const attempt = await claimNextQueuedSource('w:lease');

    expect(attempt.source).toBeNull();
    expect(attempt.contended).toBe(false);
  });

  it('counts and claims the work again once the backoff has elapsed', async () => {
    await queueSource('src_a', inTheFuture());
    await queueSource('src_b', inTheFuture());
    expect(await getQueueDepth()).toBe(0);

    await testDb!
      .update(sourcesCurrentSchema)
      .set({ nextAttemptAt: inThePast() })
      .where(eq(sourcesCurrentSchema.id, 'src_a'));

    expect(await getQueueDepth()).toBe(1);
    expect((await getQueueStats(leaseCutoff())).queued).toBe(1);

    const attempt = await claimNextQueuedSource('w:lease');
    expect(attempt.source?.id).toBe('src_a');
    expect(attempt.source?.nextAttemptAt).toBeNull();

    const dispatch = await dispatchProcessors('worker-chain', 'replace');
    expect(dispatch.spawned).toBe(0); // src_a is now claimed, nothing left ready
  });
});

describe('a queue with no backoff set', () => {
  it('treats NULL as ready everywhere', async () => {
    await queueSource('src_a', null);
    await queueSource('src_b', null);

    expect(await getQueueDepth()).toBe(2);
    expect((await getQueueStats(leaseCutoff())).queued).toBe(2);

    const dispatch = await dispatchProcessors('upload-start', 'grow');
    expect(dispatch.desiredWorkers).toBe(1);
    expect(dispatch.spawned).toBe(1);

    const attempt = await claimNextQueuedSource('w:lease');
    expect(attempt.source?.id).toBe('src_a');
  });

  it('round-robins across users so many small queues cannot starve a large batch', async () => {
    const base = Date.now() - 1_000_000;

    for (let index = 0; index < 500; index += 1) {
      await queueSource(
        `src_captain_${index}`,
        null,
        'user_queue',
        new Date(base + index).toISOString()
      );
    }

    const singles: string[] = [];
    for (let index = 0; index < 50; index += 1) {
      const userId = `user_single_${index}`;
      await createUser(userId);
      singles.push(userId);
      await queueSource(
        `src_single_${index}`,
        null,
        userId,
        new Date(base + 500 + index).toISOString()
      );
    }

    const claimedOwners: string[] = [];
    for (let index = 0; index < 52; index += 1) {
      const attempt = await claimNextQueuedSource(`w:lease_${index}`);
      expect(attempt.source).not.toBeNull();
      claimedOwners.push(attempt.source!.userId);
    }

    expect(claimedOwners[0]).toBe('user_queue');
    expect(claimedOwners.slice(1, 51).sort()).toEqual([...singles].sort());
    expect(claimedOwners[51]).toBe('user_queue');
  });

  async function seedLargeBatchAndTwoSingles(): Promise<void> {
    const base = Date.now() - 1_000_000;
    for (const [id, offset] of [
      ['src_cap_0', 0],
      ['src_cap_1', 1],
      ['src_cap_2', 2],
    ] as const) {
      await queueSource(id, null, 'user_queue', new Date(base + offset).toISOString());
    }
    await createUser('user_small_a');
    await createUser('user_small_b');
    await queueSource('src_small_a', null, 'user_small_a', new Date(base + 10).toISOString());
    await queueSource('src_small_b', null, 'user_small_b', new Date(base + 11).toISOString());
  }

  it('keeps round-robin turns when claimed items complete', async () => {
    await seedLargeBatchAndTwoSingles();

    const owners: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const leaseId = `w:complete_${index}`;
      const attempt = await claimNextQueuedSource(leaseId);
      expect(attempt.source).not.toBeNull();
      owners.push(attempt.source!.userId);
      await completeSource(attempt.source!.id, leaseId);
    }

    // The large batch serves one item, then both small queues get a turn before
    // it takes a second: completing the claimed row must not collapse its turn.
    expect(owners.slice(0, 3)).toEqual(['user_queue', 'user_small_a', 'user_small_b']);
    expect(owners[3]).toBe('user_queue');
  });

  it('keeps round-robin turns when claimed items are deferred', async () => {
    await seedLargeBatchAndTwoSingles();

    const owners: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const leaseId = `w:defer_${index}`;
      const attempt = await claimNextQueuedSource(leaseId);
      expect(attempt.source).not.toBeNull();
      owners.push(attempt.source!.userId);
      await recordSourceDeferral(attempt.source!.id, leaseId, 'waiting for budget');
    }

    // A deferral leaves the item queued with a backoff, but the user has still
    // had its turn; the other queues must go before this user's next item.
    expect(owners.slice(0, 3)).toEqual(['user_queue', 'user_small_a', 'user_small_b']);
    expect(owners[3]).toBe('user_queue');
  });
});
