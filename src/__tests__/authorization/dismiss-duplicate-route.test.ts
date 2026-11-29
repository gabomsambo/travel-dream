/**
 * @jest-environment node
 *
 * GET and DELETE /api/places/dismiss-duplicate against the real handler and a
 * real SQLite file. The fixture import must stay first.
 */
import {
  ALICE,
  BOB,
  FIXTURE,
  apiRequest,
  assertLocalDatabase,
  readCell,
  resetTenantFixture,
} from '../helpers/tenant-fixture';

jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn(),
  isAuthError: jest.fn((error: unknown) => error instanceof Error && error.message === 'Unauthorized'),
}));

import { requireAuthForApi } from '@/lib/auth-helpers';

function route() {
  return require('@/app/api/places/dismiss-duplicate/route') as {
    GET: () => Promise<Response>;
    POST: (request: Request) => Promise<Response>;
    DELETE: (request: Request) => Promise<Response>;
  };
}

async function exec(sql: string, args: unknown[] = []): Promise<void> {
  const { client } = require('@/db') as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> };
  };
  await client.execute({ sql, args });
}

describe('dismiss-duplicate tenant scope', () => {
  beforeAll(async () => {
    assertLocalDatabase();
    await resetTenantFixture();
  });

  beforeEach(async () => {
    // dismissed_duplicates references users with no ON DELETE, so it has to go
    // before the fixture deletes users.
    await exec('DELETE FROM dismissed_duplicates');
    await resetTenantFixture();
    (requireAuthForApi as jest.Mock).mockResolvedValue(ALICE);
    await exec(
      `INSERT INTO dismissed_duplicates (id, user_id, place_id_1, place_id_2, reason)
       VALUES (?,?,?,?,?), (?,?,?,?,?), (?,?,?,?,?)`,
      [
        'dd_alice', ALICE.id, FIXTURE.alicePlace, 'plc_alice_second', 'alice reason',
        'dd_alice_rev', ALICE.id, 'plc_alice_second', FIXTURE.alicePlace, 'alice reason',
        'dd_bob', BOB.id, FIXTURE.alicePlace, FIXTURE.bobPlace, 'bob reason',
      ],
    );
  });

  it('lists only the caller\'s dismissals', async () => {
    const response = await route().GET();
    expect(response.status).toBe(200);
    const body = await response.json() as {
      count: number;
      dismissed: Array<{ placeId1: string; placeId2: string; reason: string | null }>;
    };
    expect(body.count).toBe(2);
    expect(body.dismissed.map((row) => row.reason).sort()).toEqual(['alice reason', 'alice reason']);
    expect(body.dismissed.map((row) => `${row.placeId1}:${row.placeId2}`).sort()).toEqual([
      `${FIXTURE.alicePlace}:plc_alice_second`,
      `plc_alice_second:${FIXTURE.alicePlace}`,
    ]);
    expect(JSON.stringify(body)).not.toContain(FIXTURE.bobPlace);
  });

  it('leaves another tenant\'s pair in place when the caller names the same places', async () => {
    const response = await route().DELETE(apiRequest('http://localhost/api/places/dismiss-duplicate', 'DELETE', {
      pairs: [{ placeId1: FIXTURE.alicePlace, placeId2: FIXTURE.bobPlace }],
    }));

    expect(response.status).toBe(404);
    expect(await readCell('SELECT reason FROM dismissed_duplicates WHERE id = ?', ['dd_bob'])).toBe('bob reason');
    expect(await readCell('SELECT count(*) FROM dismissed_duplicates WHERE user_id = ?', [ALICE.id])).toBe(2);
  });

  it('removes both directions of the caller\'s own pair', async () => {
    const response = await route().DELETE(apiRequest('http://localhost/api/places/dismiss-duplicate', 'DELETE', {
      pairs: [{ placeId1: FIXTURE.alicePlace, placeId2: 'plc_alice_second' }],
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as { undismissed: number };
    expect(body.undismissed).toBe(1);
    expect(await readCell('SELECT count(*) FROM dismissed_duplicates WHERE user_id = ?', [ALICE.id])).toBe(0);
    expect(await readCell('SELECT reason FROM dismissed_duplicates WHERE id = ?', ['dd_bob'])).toBe('bob reason');
  });

  it('refuses to record a pair that names another tenant\'s place', async () => {
    const response = await route().POST(apiRequest('http://localhost/api/places/dismiss-duplicate', 'POST', {
      pairs: [{ placeId1: FIXTURE.alicePlace, placeId2: FIXTURE.bobPlace }],
    }));

    expect(response.status).toBe(404);
    expect(await readCell('SELECT count(*) FROM dismissed_duplicates WHERE user_id = ?', [ALICE.id])).toBe(2);
    expect(await readCell('SELECT count(*) FROM dismissed_duplicates WHERE user_id = ?', [BOB.id])).toBe(1);
  });

  it('refuses an anonymous caller', async () => {
    (requireAuthForApi as jest.Mock).mockRejectedValue(new Error('Unauthorized'));
    const response = await route().GET();
    expect(response.status).toBe(401);
    expect(await readCell('SELECT count(*) FROM dismissed_duplicates')).toBe(3);
  });
});
