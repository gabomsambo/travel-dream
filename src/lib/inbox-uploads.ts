/**
 * Builds the Inbox uploads summary (`GET /api/inbox/uploads`): every mass
 * upload the user made, grouped by batch, with what happened to each
 * screenshot and each place.
 *
 * Every query goes through `forUser()`. Ids read out of JSON (`outcome`,
 * `upload_sessions.meta.duplicates`) are treated as untrusted input to a
 * scoped query, never as proof of ownership.
 */
import 'server-only';
import { and, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { attachments, places, sources, sourcesToPlaces, uploadSessions } from '@/db/schema';
import type { InboxPlaceAddedAnotherWay } from '@/lib/inbox-page-model';
import { rankingSource } from '@/lib/review-order';
import { forUser } from '@/lib/tenant-db';
import { toUserFriendlyError } from '@/lib/mass-upload/friendly-error';
import { reviewChecks } from '@/lib/review/review-checks';
import { PLACE_KINDS, type PlaceKind } from '@/types/database';
import type {
  InboxHandAdd,
  InboxPlaceStatus,
  InboxScreenshotOutcome,
  InboxUploadBatch,
  InboxUploadPlace,
  InboxUploadPlaceRow,
  InboxUploadScreenshot,
  InboxUploadSkipped,
  InboxUploadsResponse,
} from '@/types/inbox-uploads';

// SQLite's bound-parameter limit is generous on libSQL, but stay well under it.
const CHUNK = 500;

type SourceMeta = (typeof sources.$inferSelect)['meta'];

/** `CURRENT_TIMESTAMP` writes `YYYY-MM-DD HH:MM:SS` (UTC); the app writes ISO. */
function toIso(value: string): string {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? value : new Date(ms).toISOString();
}

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
}

async function chunked<T>(all: string[], query: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const unique = Array.from(new Set(all));
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += CHUNK) out.push(...(await query(unique.slice(i, i + CHUNK))));
  return out;
}

function screenshotOutcome(status: string, placeCount: number): InboxScreenshotOutcome {
  if (status === 'completed') return placeCount > 0 ? 'places' : 'noPlaceFound';
  if (status === 'failed' || status === 'stalled') return 'couldNotRead';
  if (status === 'cancelled') return 'cancelled';
  // uploaded / queued / extracting / enriching, or anything unrecognised: no verdict yet.
  return 'stillReading';
}

function isDismissed(meta: SourceMeta): boolean {
  const at = meta?.inbox?.dismissedAt;
  return typeof at === 'string' && at.trim().length > 0;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asKind(value: unknown): PlaceKind | null {
  return typeof value === 'string' && (PLACE_KINDS as readonly string[]).includes(value)
    ? (value as PlaceKind)
    : null;
}

/** First place the cached read named. An empty read pre-fills nothing. */
function handAddFrom(meta: SourceMeta): InboxHandAdd | null {
  const extraction = meta?.massUpload?.extraction as { places?: unknown } | undefined;
  if (!extraction || !Array.isArray(extraction.places)) return null;
  for (const raw of extraction.places) {
    if (!raw || typeof raw !== 'object') continue;
    const place = raw as Record<string, unknown>;
    const name = textOrNull(place.name);
    if (!name) continue;
    return {
      name,
      kind: asKind(place.kind),
      city: textOrNull(place.city),
      country: textOrNull(place.country),
      admin: textOrNull(place.admin),
      description: textOrNull(place.description),
    };
  }
  return null;
}

function addTo(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (!list) map.set(key, [value]);
  else if (!list.includes(value)) list.push(value);
}

function needsCheck(row: {
  city: string | null;
  kind: string | null;
  confidence: number | null;
  coords: { lat: number; lon: number } | null;
} | undefined): boolean {
  if (!row) return true;
  return reviewChecks({
    coords: row.coords,
    city: row.city,
    confidence: row.confidence,
    kind: row.kind ?? '',
  }).length > 0;
}

function placeRow(list: InboxUploadPlace[]): InboxUploadPlaceRow {
  return {
    placeIds: list.map((p) => p.id),
    sourceIds: Array.from(new Set(list.flatMap((p) => p.sourceIds))),
    places: list,
  };
}

function labelJoinedPlaces(
  outcome: { created: string[]; linked: string[] } | null,
  joined: string[],
  createdByPhoto: (placeId: string) => boolean
): { createdPlaceIds: string[]; linkedPlaceIds: string[] } {
  if (!outcome) {
    const createdPlaceIds = joined.filter(createdByPhoto);
    const created = new Set(createdPlaceIds);
    return { createdPlaceIds, linkedPlaceIds: joined.filter((id) => !created.has(id)) };
  }
  const joinedSet = new Set(joined);
  const createdPlaceIds = outcome.created.filter((id) => joinedSet.has(id));
  const named = new Set(createdPlaceIds);
  const linkedPlaceIds: string[] = [];
  for (const id of outcome.linked) {
    if (!joinedSet.has(id) || named.has(id)) continue;
    named.add(id);
    linkedPlaceIds.push(id);
  }
  for (const id of joined) {
    if (named.has(id)) continue;
    named.add(id);
    linkedPlaceIds.push(id);
  }
  return { createdPlaceIds, linkedPlaceIds };
}

function bucketPlaces(createdPlaces: InboxUploadPlace[], linkedPlaces: InboxUploadPlace[]): {
  toReview: InboxUploadPlace[];
  added: InboxUploadPlace[];
  notAPlace: InboxUploadPlace[];
  alreadyInLibrary: InboxUploadPlace[];
} {
  const toReview: InboxUploadPlace[] = [];
  const added: InboxUploadPlace[] = [];
  const notAPlace: InboxUploadPlace[] = [];
  const alreadyInLibrary: InboxUploadPlace[] = [];
  const take = (place: InboxUploadPlace, linked: boolean) => {
    if (place.status === 'archived') notAPlace.push(place);
    else if (place.status === 'library') (linked ? alreadyInLibrary : added).push(place);
    else toReview.push(place);
  };
  for (const place of createdPlaces) take(place, false);
  for (const place of linkedPlaces) take(place, true);
  return { toReview, added, notAPlace, alreadyInLibrary };
}

function distinctToReviewPlaceIds(uploads: InboxUploadBatch[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const batch of uploads) {
    for (const id of batch.rows.toReview.placeIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export async function getInboxUploads(userId: string): Promise<Omit<InboxUploadsResponse, 'status'>> {
  const tdb = forUser(userId);
  const sessionIdOf = sql<string | null>`json_extract(${sources.meta}, '$.uploadInfo.sessionId')`;

  // Mass-upload screenshots only. `pending` (and NULL) is the older uploader's
  // resting state, including production's deliberate legacy rows.
  const sourceRows = await tdb.selectFields(
    sources,
    {
      id: sources.id,
      uri: sources.uri,
      meta: sources.meta,
      createdAt: sources.createdAt,
      processingStatus: sources.processingStatus,
      processingAttempts: sources.processingAttempts,
      processingError: sources.processingError,
      sessionId: sessionIdOf,
    },
    and(eq(sources.type, 'screenshot'), ne(sources.processingStatus, 'pending'), sql`${sessionIdOf} IS NOT NULL`) as SQL
  ).orderBy(sources.createdAt, sources.id);

  const sessionRows = await tdb.selectFields(uploadSessions, {
    id: uploadSessions.id,
    startedAt: uploadSessions.startedAt,
    meta: uploadSessions.meta,
  });
  const sessionsById = new Map(sessionRows.map((s) => [s.id, s]));

  // Dismissed screenshots stay on disk and still count toward the batch, but
  // they leave every outcome row. The Inbox hides them; it does not delete them.
  const dismissedBySession = new Map<string, { count: number; earliest: string }>();
  const visibleRows = sourceRows.filter((row) => {
    const sessionId = row.sessionId ? String(row.sessionId) : '';
    if (!sessionId || !isDismissed(row.meta)) return true;
    const createdAt = toIso(row.createdAt);
    const existing = dismissedBySession.get(sessionId);
    if (!existing) dismissedBySession.set(sessionId, { count: 1, earliest: createdAt });
    else dismissedBySession.set(sessionId, {
      count: existing.count + 1,
      earliest: createdAt < existing.earliest ? createdAt : existing.earliest,
    });
    return false;
  });

  // ---- per-screenshot places: the live join, labelled by the recorded outcome.
  // No outcome record: derived from which places carry this screenshot as a photo.
  const sourceIds = visibleRows.map((s) => s.id);
  const links = await chunked(sourceIds, (part) =>
    tdb.selectFieldsVia(
      sourcesToPlaces,
      { sourceId: sourcesToPlaces.sourceId, placeId: sourcesToPlaces.placeId },
      inArray(sourcesToPlaces.sourceId, part)
    )
  );
  const linksBySource = new Map<string, string[]>();
  for (const link of links) addTo(linksBySource, link.sourceId, link.placeId);

  const recorded = (meta: SourceMeta) => {
    const outcome = meta?.massUpload?.outcome as { created?: unknown; linked?: unknown } | undefined;
    if (!outcome || !Array.isArray(outcome.created) || !Array.isArray(outcome.linked)) return null;
    const linked = (outcome.linked as Array<{ placeId?: unknown } | null>).map((l) => l?.placeId);
    return { created: ids(outcome.created), linked: ids(linked) };
  };

  // Legacy rows: a place that carries this screenshot as a photo was created
  // from it (createPlacesFromPipeline attaches the screenshot only to places it
  // inserts); a joined place without it was an existing place it was linked to.
  const legacyPlaceIds = visibleRows.filter((s) => !recorded(s.meta)).flatMap((s) => linksBySource.get(s.id) ?? []);
  const photoRows = await chunked(legacyPlaceIds, (part) =>
    tdb.selectFieldsVia(attachments, { placeId: attachments.placeId, uri: attachments.uri }, inArray(attachments.placeId, part))
  );
  const photoKeys = new Set(photoRows.map((a) => `${a.placeId}\n${a.uri}`));

  const screenshots = visibleRows.map((s) => {
    const status = s.processingStatus ?? 'pending';
    const outcome = recorded(s.meta);
    const joined = linksBySource.get(s.id) ?? [];
    const { createdPlaceIds, linkedPlaceIds } = labelJoinedPlaces(
      outcome,
      joined,
      (placeId) => photoKeys.has(`${placeId}\n${s.uri}`)
    );
    const view: InboxUploadScreenshot = {
      sourceId: s.id,
      createdAt: s.createdAt,
      name: s.meta?.uploadInfo?.originalName ?? s.meta?.filename ?? null,
      imageUrl: s.meta?.massUpload?.thumbnailUrl ?? s.meta?.uploadInfo?.thumbnailPath ?? s.uri ?? null,
      processingStatus: status,
      outcome: screenshotOutcome(status, createdPlaceIds.length + linkedPlaceIds.length),
      createdPlaceIds,
      linkedPlaceIds,
      handAdd: handAddFrom(s.meta),
      outcomeDerived: !outcome && (status === 'completed' || joined.length > 0),
    };
    return {
      view,
      sessionId: String(s.sessionId),
      createdAt: toIso(s.createdAt),
      error: s.processingError,
      attempts: s.processingAttempts ?? 0,
    };
  });

  // ---- the places themselves, re-scoped: a joined id is not proof of ownership.
  const placeIds = screenshots.flatMap((s) => [...s.view.createdPlaceIds, ...s.view.linkedPlaceIds]);
  const placeRows = await chunked(placeIds, (part) =>
    tdb.selectFields(
      places,
      {
        id: places.id,
        name: places.name,
        city: places.city,
        country: places.country,
        status: places.status,
        createdAt: places.createdAt,
        kind: places.kind,
coords: places.coords,
        confidence: places.confidence,
      },
      inArray(places.id, part)
    )
  );
  const placesById = new Map(placeRows.map((p) => [p.id, p]));
  for (const { view } of screenshots) {
    view.createdPlaceIds = view.createdPlaceIds.filter((id) => placesById.has(id));
    view.linkedPlaceIds = view.linkedPlaceIds.filter((id) => placesById.has(id));
    view.outcome = screenshotOutcome(view.processingStatus, view.createdPlaceIds.length + view.linkedPlaceIds.length);
  }

  // ---- skipped re-uploads, and the earlier screenshot each one matched.
  const skippedBySession = new Map<string, Array<{ originalName: string; duplicateOf: string | null }>>();
  for (const session of sessionRows) {
    const list = (Array.isArray(session.meta?.duplicates) ? session.meta.duplicates : [])
      .filter((d) => d && typeof d.originalName === 'string')
      .map((d) => ({ originalName: d.originalName, duplicateOf: typeof d.duplicateOf === 'string' ? d.duplicateOf : null }));
    if (list.length > 0) skippedBySession.set(session.id, list);
  }
  const originalIds = Array.from(skippedBySession.values()).flat().map((d) => d.duplicateOf).filter((id): id is string => !!id);
  const originals = await chunked(originalIds, (part) =>
    tdb.selectFields(sources, { id: sources.id, createdAt: sources.createdAt, sessionId: sessionIdOf }, inArray(sources.id, part))
  );
  const originalsById = new Map(originals.map((o) => [o.id, o]));

  // ---- group into batches. A session with neither screenshots nor skips
  // (the old uploader's leftovers) is not a batch.
  const batchIds = new Set([
    ...screenshots.map((s) => s.sessionId),
    ...skippedBySession.keys(),
    ...dismissedBySession.keys(),
  ]);
  const batches: InboxUploadBatch[] = [];

  for (const sessionId of batchIds) {
    const own = screenshots.filter((s) => s.sessionId === sessionId);
    const created = new Map<string, string[]>();
    const linked = new Map<string, string[]>();
    for (const s of own) {
      for (const p of s.view.createdPlaceIds) addTo(created, p, s.view.sourceId);
      for (const p of s.view.linkedPlaceIds) addTo(linked, p, s.view.sourceId);
    }
    // A place this batch created and another of its screenshots then matched
    // is still a new place, seen in both screenshots.
    for (const [p, from] of linked) {
      if (!created.has(p)) continue;
      for (const sourceId of from) addTo(created, p, sourceId);
      linked.delete(p);
    }

    const toPlaces = (map: Map<string, string[]>): InboxUploadPlace[] =>
      Array.from(map).flatMap(([id, sourceIds]) => {
        const row = placesById.get(id);
        if (!row) return [];
        return [{
          id,
          name: row.name,
          city: row.city,
          country: row.country,
          status: row.status as InboxPlaceStatus,
          createdAt: row.createdAt,
          sourceIds,
        }];
      });
    const createdPlaces = toPlaces(created);
    const linkedPlaces = toPlaces(linked);
    const buckets = bucketPlaces(createdPlaces, linkedPlaces);
    const sourcesWith = (outcome: InboxScreenshotOutcome) =>
      own.filter((s) => s.view.outcome === outcome).map((s) => s.view.sourceId);

    const skipped: InboxUploadSkipped[] = (skippedBySession.get(sessionId) ?? []).map((d) => {
      const original = d.duplicateOf ? originalsById.get(d.duplicateOf) : undefined;
      const originalSession = original?.sessionId ? sessionsById.get(original.sessionId) : undefined;
      return {
        originalName: d.originalName,
        duplicateOfSourceId: original ? original.id : null,
        duplicateOfSessionId: original?.sessionId ?? null,
        duplicateOfUploadedAt: original ? toIso(originalSession?.startedAt ?? original.createdAt) : null,
      };
    });

    const session = sessionsById.get(sessionId);
    const dismissed = dismissedBySession.get(sessionId);
    const earliest = own.map((s) => s.createdAt).sort()[0] ?? dismissed?.earliest;
    batches.push({
      sessionId,
      uploadedAt: toIso(session?.startedAt ?? earliest ?? new Date(0).toISOString()),
      screenshotCount: own.length + skipped.length + (dismissed?.count ?? 0),
      dismissedCount: dismissed?.count ?? 0,
      placesRead: createdPlaces.length + linkedPlaces.length,
      newPlaces: createdPlaces.length,
      rows: {
        toReview: {
          ...placeRow(buckets.toReview),
checkCount: buckets.toReview.filter((place) => needsCheck(placesById.get(place.id))).length,
          lookRightPlaceIds: buckets.toReview
            .filter((place) => !needsCheck(placesById.get(place.id)))
            .map((place) => place.id),
        },
        added: placeRow(buckets.added),
        notAPlace: placeRow(buckets.notAPlace),
        alreadyInLibrary: placeRow(buckets.alreadyInLibrary),
        uploadedBefore: { items: skipped },
        noPlaceFound: { sourceIds: sourcesWith('noPlaceFound') },
        couldNotRead: {
          sourceIds: sourcesWith('couldNotRead'),
          items: own
            .filter((s) => s.view.outcome === 'couldNotRead')
            .map((s) => ({
              sourceId: s.view.sourceId,
              status: s.view.processingStatus as 'failed' | 'stalled',
              error: toUserFriendlyError(s.error ?? ''),
              attempts: s.attempts,
            })),
        },
        stillReading: { sourceIds: sourcesWith('stillReading') },
        cancelled: { sourceIds: sourcesWith('cancelled') },
      },
      screenshots: own.map((s) => s.view),
      outcomeDerived: own.some((s) => s.view.outcomeDerived),
    });
  }

  const uploads = batches.sort(
    (a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt) || (a.sessionId < b.sessionId ? 1 : -1)
  );
  return { uploads, toReviewPlaceIds: distinctToReviewPlaceIds(uploads) };
}

/**
 * Inbox places that no mass-upload batch names. Hand-added and imported places
 * land here; a place this summary already reports is excluded even when the
 * caller passes an id it does not own, because the place read is scoped.
 */
export async function getInboxPlacesAddedAnotherWay(
  userId: string,
  coveredPlaceIds: string[],
  renderedLinkSourceIds: string[]
): Promise<InboxPlaceAddedAnotherWay[]> {
  const covered = new Set(coveredPlaceIds);
  const renderedLinks = new Set(renderedLinkSourceIds);
  const tdb = forUser(userId);
  const rows = await tdb.selectFields(
    places,
    { id: places.id, name: places.name, createdAt: places.createdAt },
    eq(places.status, 'inbox')
  );
  const uncovered = rows.filter((row) => !covered.has(row.id));
  const links = await chunked(
    uncovered.map((row) => row.id),
    (part) => tdb.selectFieldsVia(
      sourcesToPlaces,
      { sourceId: sourcesToPlaces.sourceId, placeId: sourcesToPlaces.placeId },
      inArray(sourcesToPlaces.placeId, part)
    )
  );
  const sourceRows = await chunked(
    links.map((link) => link.sourceId),
    (part) => tdb.selectFields(
      sources,
      { id: sources.id, type: sources.type, createdAt: sources.createdAt },
      inArray(sources.id, part)
    )
  );
  const sourcesById = new Map(sourceRows.map((source) => [source.id, source]));
  const sourcesByPlace = new Map<string, typeof sourceRows>();
  for (const link of links) {
    const source = sourcesById.get(link.sourceId);
    if (!source) continue;
    const list = sourcesByPlace.get(link.placeId) ?? [];
    list.push(source);
    sourcesByPlace.set(link.placeId, list);
  }
  return uncovered
    .flatMap((row) => {
      const placeSources = sourcesByPlace.get(row.id) ?? [];
      // A social link with its own saved-link card already shows these places;
      // repeating them in the generic section doubled the same discoveries. A
      // link beyond the Inbox's capped list has no card, so its places stay.
      if (placeSources.some((source) => source.type === 'url' && renderedLinks.has(source.id))) return [];
      const source = rankingSource(placeSources);
      return {
        id: row.id,
        name: row.name,
        createdAt: row.createdAt,
        sourceCreatedAt: source?.createdAt ?? '',
        sourceId: source?.id ?? '',
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}
