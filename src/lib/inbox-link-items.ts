import 'server-only';
import { desc, eq, inArray } from 'drizzle-orm';
import { places, sourcesToPlaces } from '@/db/schema';
import { sourcesCurrentSchema } from '@/db/schema/sources-current';
import { forUser } from '@/lib/tenant-db';
import type { LinkKind, LinkPlatform } from '@/types/link-import';

const MAX_INBOX_LINKS = 30;

export interface InboxLinkItem {
  id: string;
  url: string;
  createdAt: string;
  platform: LinkPlatform;
  kind: LinkKind;
  processingStatus: string;
  title: string | null;
  author: string | null;
  placeName: string | null;
  hasHelpfulContext: boolean;
  resolutionStatus: string;
  readerMessage?: string | null;
  /** What the page reader detected: a carousel post or a video post. */
  contentKind?: 'photo' | 'video' | null;
  photoImportStatus?: 'importing' | 'imported' | 'failed' | null;
  /** When the current import was requested; lets the Inbox offer a retry once an `importing` one has gone stale. */
  photoImportRequestedAt?: string | null;
  photoImportSessionId?: string | null;
  photoImportCount?: number;
  photoReadCompleted: number;
  photoReadFailed: number;
  photoReadTotal: number;
  photoImportRemoved: boolean;
  photoSourceIds: string[];
  libraryPlaces: Array<{ id: string; name: string }>;
  removedPlaceCount: number;
  places: Array<{ id: string; name: string; status: string }>;
}

/** The single place that turns a page-reader reason into user-facing copy. */
export function tiktokReaderMessage(reason: string | undefined, errored: boolean): string | null {
  if (reason === 'disabled') return "Couldn't read TikTok.";
  if (reason === 'gone') return "Couldn't read TikTok because the post is gone.";
  if (reason === 'unavailable') return "Couldn't read TikTok because the post is unavailable.";
  if (reason === 'format_changed') return "Couldn't read TikTok's page format.";
  if (reason === 'daily_limit') return "Today's TikTok reading limit is used up. Try again tomorrow.";
  if (reason === 'blocked' || reason === 'transient' || reason === 'throttled' || reason === 'safety_unavailable' || errored) {
    return "Couldn't read TikTok right now.";
  }
  return null;
}

/** Instagram page reads often hit a login wall, so keep the recovery instruction short. */
export function instagramReaderMessage(reason: string | undefined, errored: boolean): string | null {
  if (reason === 'gone') return "Couldn't read Instagram because the post is no longer available.";
  if (errored) return 'Could not read Instagram. Add the caption below to try again.';
  if (reason === 'transient' || reason === 'throttled' || reason === 'safety_unavailable') return null;
  if (!reason) return null;
  return 'Could not read Instagram. Add the caption below to try again.';
}

/** Recent social links and their own user's extracted places for the Inbox. */
export async function getInboxLinkItems(userId: string): Promise<InboxLinkItem[]> {
  const tdb = forUser(userId);
  const sources = await tdb.select(sourcesCurrentSchema, eq(sourcesCurrentSchema.type, 'url'))
    .orderBy(desc(sourcesCurrentSchema.createdAt))
    .limit(MAX_INBOX_LINKS);
  if (sources.length === 0) return [];

  const sourceIds = sources.map((source) => source.id);
  const edges = await tdb.selectFieldsVia(
    sourcesToPlaces,
    { sourceId: sourcesToPlaces.sourceId, placeId: sourcesToPlaces.placeId },
    inArray(sourcesToPlaces.sourceId, sourceIds),
  );
  const placeIds = Array.from(new Set(edges.map((edge) => edge.placeId)));
  const placeRows = placeIds.length === 0
    ? []
    : await tdb.selectFields(
        places,
        { id: places.id, name: places.name, status: places.status },
        inArray(places.id, placeIds),
      );
  const placesById = new Map(placeRows.map((place) => [place.id, place]));
  const sourcePlaces = new Map<string, InboxLinkItem['places']>();
  for (const edge of edges) {
    const place = placesById.get(edge.placeId);
    if (!place) continue;
    const list = sourcePlaces.get(edge.sourceId) ?? [];
    list.push({ id: place.id, name: place.name, status: place.status });
    sourcePlaces.set(edge.sourceId, list);
  }

  const importedPhotoIds = Array.from(new Set(sources.flatMap((source) => source.meta?.link?.tiktokPhotoImport?.sourceIds ?? [])));
  const importedPhotos = importedPhotoIds.length > 0
    ? await tdb.selectFields(sourcesCurrentSchema, {
        id: sourcesCurrentSchema.id,
        processingStatus: sourcesCurrentSchema.processingStatus,
      }, inArray(sourcesCurrentSchema.id, importedPhotoIds))
    : [];
  const photoStatus = new Map(importedPhotos.map((photo) => [photo.id, photo.processingStatus ?? 'pending']));

  return sources.flatMap((source) => {
    const link = source.meta?.link;
    if (!link || (link.platform !== 'tiktok' && link.platform !== 'instagram')) return [];
    const details = link.details;
    const placeName = link.placeName ?? details?.placeName ?? null;
    const title = details?.title ?? source.meta?.title ?? null;
    const author = details?.author ?? source.meta?.author ?? null;
    const pageProvider = link.providers.find((provider) => provider.provider === 'tiktok-page');
    const instagramProvider = link.providers.find((provider) => provider.provider === 'instagram-preview');
    const importState = link.tiktokPhotoImport;
    const photoSourceIds = importState?.sourceIds ?? [];
    const existingPhotoSourceIds = photoSourceIds.filter((id) => photoStatus.has(id));
    const linkedPlaces = sourcePlaces.get(source.id) ?? [];
    const recordedPlaceIds = new Set([
      ...(source.meta?.massUpload?.outcome?.created ?? []),
      ...(source.meta?.massUpload?.outcome?.linked ?? []).map((place) => place.placeId),
    ]);
    const livePlaceIds = new Set(linkedPlaces.map((place) => place.id));
    const extraction: unknown = source.meta?.massUpload?.extraction;
    const extractionPlaces = extraction && typeof extraction === 'object' && 'places' in extraction
      ? extraction.places
      : null;
    const hasFoundPlaces = linkedPlaces.length > 0 || (Array.isArray(extractionPlaces) && extractionPlaces.length > 0);
    const waitingOnRead = ['uploaded', 'queued', 'extracting', 'enriching', 'stalled'].includes(source.processingStatus ?? 'pending');
    const hasHelpfulContext = Boolean(
      link.captionText?.trim() || details?.caption?.trim() || title?.trim() || placeName?.trim()
    );
    return [{
      id: source.id,
      url: source.uri,
      createdAt: source.createdAt,
      platform: link.platform,
      kind: link.kind,
      processingStatus: source.processingStatus ?? 'pending',
      title,
      author,
      placeName,
      hasHelpfulContext,
      resolutionStatus: link.resolution.status,
      readerMessage: waitingOnRead || hasFoundPlaces ? null : link.platform === 'tiktok'
        ? tiktokReaderMessage(pageProvider?.reason, pageProvider?.status === 'error')
        : link.kind === 'instagram-share' && link.resolution.status === 'unresolved'
          // A share link that never reached its post had no preview read at all.
          ? instagramReaderMessage('unavailable', false)
          : instagramReaderMessage(instagramProvider?.reason, instagramProvider?.status === 'error'),
      contentKind: details?.contentKind ?? null,
      photoImportStatus: importState?.status ?? null,
      photoImportRequestedAt: importState?.requestedAt ?? null,
      photoImportSessionId: importState?.sessionId ?? null,
      photoImportCount: photoSourceIds.length > 0 ? existingPhotoSourceIds.length : importState?.count ?? 0,
      photoReadCompleted: existingPhotoSourceIds.filter((id) => photoStatus.get(id) === 'completed').length,
      photoReadFailed: existingPhotoSourceIds.filter((id) => photoStatus.get(id) === 'failed').length,
      photoReadTotal: existingPhotoSourceIds.length,
      photoImportRemoved: Boolean(photoSourceIds.length > 0 && existingPhotoSourceIds.length === 0),
      photoSourceIds: existingPhotoSourceIds,
      libraryPlaces: linkedPlaces.filter((place) => place.status === 'library'),
      removedPlaceCount: Array.from(recordedPlaceIds).filter((id) => !livePlaceIds.has(id)).length,
      places: linkedPlaces,
    }];
  });
}
