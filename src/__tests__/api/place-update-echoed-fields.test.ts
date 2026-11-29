/**
 * @jest-environment node
 *
 * PlaceFullView autosaves the whole place back to PATCH /api/places/[id], and
 * that row may have been written by extraction or spreadsheet import, whose
 * limits are wider than a hand-typed form. The update schema must accept the
 * place the app already stored: a bare-host website, list items over 100
 * characters, a list longer than 100, and hours values over 500 characters.
 *
 * The fixture import MUST stay first — it pins TURSO_DATABASE_URL to a local
 * file before `@/db` is loaded.
 */
import {
  ALICE,
  assertLocalDatabase,
  resetTenantFixture,
  apiRequest,
  readCell,
  useUniqueUuids,
  FIXTURE,
} from '../helpers/tenant-fixture';

jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn(),
  isAuthError: jest.fn((e: unknown) => e instanceof Error && e.message === 'Unauthorized'),
}));

jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));

import { requireAuthForApi } from '@/lib/auth-helpers';

async function seedStoredPlace(fields: {
  website: string | null;
  tags: string[];
  altNames: string[];
  companions: string[];
  hours: Record<string, string>;
}) {
  const { client } = require('@/db') as {
    client: { execute: (q: { sql: string; args: unknown[] }) => Promise<unknown> };
  };
  await client.execute({
    sql: `UPDATE places
            SET website = ?, tags = ?, alt_names = ?, companions = ?, hours = ?
          WHERE id = ? AND user_id = ?`,
    args: [
      fields.website,
      JSON.stringify(fields.tags),
      JSON.stringify(fields.altNames),
      JSON.stringify(fields.companions),
      JSON.stringify(fields.hours),
      FIXTURE.alicePlace,
      ALICE.id,
    ],
  });
}

async function patchPlace(body: unknown) {
  const mod = require('@/app/api/places/[id]/route') as {
    PATCH: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<{ status: number; json: () => Promise<unknown> }>;
  };
  const res = await mod.PATCH(apiRequest(`http://localhost/api/places/${FIXTURE.alicePlace}`, 'PATCH', body), {
    params: Promise.resolve({ id: FIXTURE.alicePlace }),
  });
  return { status: res.status, body: await res.json() };
}

const LONG_ITEM = 'x'.repeat(120);
const LONG_HOURS = 'h'.repeat(600);

function echoedPayload(website: string | null) {
  return {
    name: 'Alice Cafe',
    kind: 'cafe',
    description: '',
    city: null,
    country: null,
    admin: null,
    address: null,
    coords: null,
    altNames: ['alt'.repeat(100)],
    tags: Array.from({ length: 101 }, () => LONG_ITEM),
    vibes: [LONG_ITEM],
    activities: [LONG_ITEM],
    cuisine: [LONG_ITEM],
    amenities: [LONG_ITEM],
    price_level: null,
    best_time: null,
    ratingSelf: 0,
    website,
    phone: null,
    email: null,
    hours: { monday: LONG_HOURS },
    visitStatus: 'not_visited',
    priority: 0,
    lastVisited: null,
    plannedVisit: null,
    recommendedBy: null,
    companions: ['y'.repeat(150)],
    notes: 'edited after the autosave',
    practicalInfo: '',
  };
}

describe('PATCH /api/places/[id] accepts the place the editor echoes back', () => {
  beforeAll(async () => {
    assertLocalDatabase();
    useUniqueUuids();
    await resetTenantFixture();
  });

  beforeEach(async () => {
    await resetTenantFixture();
    (requireAuthForApi as jest.Mock).mockResolvedValue(ALICE);
  });

  it('saves a bare-host website and wide list and hours values already in the row', async () => {
    await seedStoredPlace({
      website: 'cafe.example',
      tags: Array.from({ length: 101 }, () => LONG_ITEM),
      altNames: ['alt'.repeat(100)],
      companions: ['y'.repeat(150)],
      hours: { monday: LONG_HOURS },
    });

    const res = await patchPlace(echoedPayload('cafe.example'));

    expect(res.status).toBe(200);
    const place = (res.body as { place: Record<string, unknown> }).place;
    expect(place.website).toBe('https://cafe.example/');
    expect(place.notes).toBe('edited after the autosave');
    expect(place.tags).toHaveLength(101);
    expect(place.hours).toEqual({ monday: LONG_HOURS });
    expect(place.companions).toEqual(['y'.repeat(150)]);
  });

  it('keeps an already-stored http website longer than the link cap', async () => {
    const longWebsite = `https://example.com/${'a'.repeat(3000)}`;
    await seedStoredPlace({
      website: longWebsite,
      tags: [],
      altNames: [],
      companions: [],
      hours: {},
    });

    const res = await patchPlace(echoedPayload(longWebsite));

    expect(res.status).toBe(200);
    const place = (res.body as { place: Record<string, unknown> }).place;
    expect(place.website).toBe(longWebsite);
    expect(place.notes).toBe('edited after the autosave');
  });

  it('drops a non-http website from the echoed body without failing the rest of the save', async () => {
    const res = await patchPlace(echoedPayload('javascript:alert(1)'));

    expect(res.status).toBe(200);
    const place = (res.body as { place: Record<string, unknown> }).place;
    expect(place.website).toBeNull();
    expect(place.notes).toBe('edited after the autosave');
    expect(place.tags).toHaveLength(101);
  });

  it('still updates an ordinary place', async () => {
    const stored = await readCell('SELECT notes FROM places WHERE id = ?', [FIXTURE.alicePlace]);
    expect(stored).toBeNull();

    const res = await patchPlace({ name: 'Alice Cafe Renamed' });

    expect(res.status).toBe(200);
    expect((res.body as { place: { name: string } }).place.name).toBe('Alice Cafe Renamed');
  });
});
