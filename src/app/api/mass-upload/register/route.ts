import { NextRequest, NextResponse, after } from 'next/server';
import { z } from 'zod';
import crypto from 'crypto';
// TODO(tenant-db): migrate to `forUser(user.id)` from '@/lib/tenant-db'.
// Not migrated in the change that introduced the accessor: rebuilds
// `upload_sessions.meta.uploadedFiles` with a `json_extract` sweep over
// sources; the sweep needs the owner predicate as part of the same change.
// See AGENTS.md § Multi-Tenancy for the rule this exemption suspends.
// eslint-disable-next-line no-restricted-imports -- unmigrated; see the TODO above
import { db } from '@/db';
import { uploadSessions } from '@/db/schema';
import { sourcesCurrentSchema } from '@/db/schema/sources-current';
import { eq, and, sql, ne, isNotNull } from 'drizzle-orm';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { withTransaction, generateSourceId } from '@/lib/db-utils';
import { BLOB_URL_REJECTED_MESSAGE } from '@/lib/blob-url';
import { isUserBlobUrl, MAX_BLOB_UPLOAD_BYTES } from '@/lib/blob-ownership';
import { BlobResponseTooLargeError } from '@/lib/blob-fetch';
import { createBlobFetchSignal, fetchBlobResponse, readResponseBufferWithinLimit } from '@/lib/blob-fetch';
import { QUEUE_CONFIG } from '@/lib/mass-upload/queue-config';
import { releaseBlobIfUnreferencedByAnyTenant } from '@/lib/shared-blob';
import { dispatchProcessors } from '@/lib/mass-upload/dispatch';

export const runtime = 'nodejs';

type SessionMeta = NonNullable<(typeof uploadSessions.$inferSelect)['meta']>;

async function sessionStillOpen(
  tx: Pick<typeof db, 'update'>,
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx
    .update(uploadSessions)
    .set({ fileCount: sql`${uploadSessions.fileCount}` })
    .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, userId)))
    .returning({ status: uploadSessions.status });
  return row != null && row.status !== 'cancelled';
}

function isProcessingStartedFlag(value: unknown): boolean {
  return value === true || value === 1;
}

/**
 * True when Start has already queued this session (or a sibling source is past
 * `uploaded`). Late registers must insert as `queued` so the queue claims them
 * without a second client hop that pagehide cannot chain.
 */
async function sessionAlreadyStarted(
  tx: Pick<typeof db, 'select'>,
  sessionId: string,
  userId: string,
  meta: SessionMeta | null | undefined,
  excludeSourceId: string,
): Promise<boolean> {
  if (isProcessingStartedFlag(meta?.processingStarted)) return true;
  const siblings = await tx
    .select({ id: sourcesCurrentSchema.id })
    .from(sourcesCurrentSchema)
    .where(and(
      eq(sourcesCurrentSchema.userId, userId),
      sql`json_extract(${sourcesCurrentSchema.meta}, '$.uploadInfo.sessionId') = ${sessionId}`,
      ne(sourcesCurrentSchema.id, excludeSourceId),
      isNotNull(sourcesCurrentSchema.processingStatus),
      ne(sourcesCurrentSchema.processingStatus, 'uploaded'),
      ne(sourcesCurrentSchema.processingStatus, 'pending'),
    ))
    .limit(1);
  return siblings.length > 0;
}

function scheduleQueueDispatch(reason: string): void {
  try {
    after(async () => {
      try {
        await dispatchProcessors(reason, 'grow');
      } catch (err) {
        console.error('[Mass Upload Register] Failed to trigger processing:', err);
      }
    });
  } catch (err) {
    console.error('[Mass Upload Register] Could not schedule processing trigger:', err);
  }
}

async function rejectClosedSession(blobUrl: string) {
  await releaseBlobIfUnreferencedByAnyTenant(blobUrl, {}, '[Register]');
  return NextResponse.json(
    { status: 'error', message: 'Upload session was closed', timestamp: new Date().toISOString() },
    { status: 409 }
  );
}

const RegisterSchema = z.object({
  sessionId: z.string().min(1),
  blobUrl: z.string().url(),
  originalName: z.string().min(1),
  fileSize: z.number().int().positive(),
  mimeType: z.string().min(1),
});

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const body = await request.json();

    const parsed = RegisterSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { status: 'error', message: 'Invalid input', errors: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }
    const { sessionId, blobUrl, originalName, fileSize, mimeType } = parsed.data;

    // Pin the caller-supplied URL to the blob store before it is fetched or stored
    if (!isUserBlobUrl(blobUrl, user.id)) {
      return NextResponse.json(
        { status: 'error', message: BLOB_URL_REJECTED_MESSAGE },
        { status: 400 }
      );
    }

    // Verify session exists and belongs to user
    const session = await db.select()
      .from(uploadSessions)
      .where(eq(uploadSessions.id, sessionId))
      .get();

    if (!session) {
      return NextResponse.json({ status: 'error', message: 'Session not found' }, { status: 404 });
    }
    if (session.userId !== user.id) {
      return NextResponse.json({ status: 'error', message: 'Forbidden' }, { status: 403 });
    }
    if (session.status === 'cancelled') {
      return rejectClosedSession(blobUrl);
    }

    // Compute real SHA-1 content hash from blob
    let sha1Hash: string;
    try {
      const blobResponse = await fetchBlobResponse(
        blobUrl,
        createBlobFetchSignal(QUEUE_CONFIG.blobFetchTimeoutMs),
      );
      if (!blobResponse.ok) {
        return NextResponse.json(
          { status: 'error', message: `Failed to fetch blob for hashing: ${blobResponse.status}` },
          { status: 502 }
        );
      }
      const blobBuffer = await readResponseBufferWithinLimit(blobResponse, MAX_BLOB_UPLOAD_BYTES);
      sha1Hash = crypto.createHash('sha1').update(blobBuffer).digest('hex');
    } catch (hashError) {
      if (hashError instanceof BlobResponseTooLargeError) {
        return NextResponse.json(
          { status: 'error', message: 'Uploaded image exceeds the size limit' },
          { status: 413 },
        );
      }
      console.error('[Register] Hash computation failed');
      // Fallback: use random hash (don't block upload on hash failure)
      sha1Hash = `fallback_${crypto.randomUUID()}`;
    }

    // Duplicate detection: check if a source with the same hash exists for this user
    const existingSource = await db.select({
      id: sourcesCurrentSchema.id,
      uri: sourcesCurrentSchema.uri,
      meta: sourcesCurrentSchema.meta,
      processingStatus: sourcesCurrentSchema.processingStatus,
    }).from(sourcesCurrentSchema)
      .where(and(
        eq(sourcesCurrentSchema.userId, user.id),
        sql`json_extract(${sourcesCurrentSchema.hash}, '$.sha1') = ${sha1Hash}`
      ))
      .limit(1)
      .get();

    if (existingSource) {
      const existingSessionId = (existingSource.meta as Record<string, unknown> & { uploadInfo?: { sessionId?: string } })?.uploadInfo?.sessionId;

      // Keep the skip as a first-class batch outcome. `uploadedFiles` contains
      // only sources actually registered to this session; pointing it at the
      // older source made later rebuilds silently erase the duplicate outcome.
      const closed = await withTransaction(async (tx) => {
        if (!(await sessionStillOpen(tx, sessionId, user.id))) return true;

        if (existingSessionId !== sessionId) {
          await tx.update(uploadSessions)
            .set({ completedCount: sql`${uploadSessions.completedCount} + 1` })
            .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)));
        }

        // Owner-scoped: a session id is client-supplied, and a source row
        // tagged with it may belong to someone else (a session row can be
        // deleted while its sources survive, and blob-complete will then let
        // another caller claim the same id). Without the userId predicate this
        // sweep pulls foreign sources into the caller's session, where the
        // cancel/start/status routes would act on them.
        const sessionSources = await tx.select({ id: sourcesCurrentSchema.id })
          .from(sourcesCurrentSchema)
          .where(and(
            eq(sourcesCurrentSchema.userId, user.id),
            sql`json_extract(${sourcesCurrentSchema.meta}, '$.uploadInfo.sessionId') = ${sessionId}`
          ));
        // Re-read meta so a concurrent Start's `processingStarted` is kept.
        const [currentSession] = await tx.select({ meta: uploadSessions.meta })
          .from(uploadSessions)
          .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)))
          .limit(1);
        const currentMeta = currentSession?.meta;
        const allSourceIds = sessionSources.map((s: { id: string }) => s.id);

        await tx.update(uploadSessions)
          .set({
            meta: {
              ...(currentMeta ?? { uploadedFiles: [], errors: [] }),
              uploadedFiles: allSourceIds,
              errors: currentMeta?.errors ?? [],
              duplicates: [
                ...(currentMeta?.duplicates ?? []),
                { originalName, duplicateOf: existingSource.id },
              ],
            },
          })
          .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)));
        return false;
      });

      if (closed) {
        return rejectClosedSession(blobUrl);
      }

      await releaseBlobIfUnreferencedByAnyTenant(blobUrl, {}, '[Register]');

      return NextResponse.json({
        status: 'duplicate',
        sourceId: existingSource.id,
        blobUrl: existingSource.uri,
        message: existingSessionId === sessionId
          ? 'Image already uploaded in this session'
          : 'Image already exists from a previous upload',
        timestamp: new Date().toISOString(),
      });
    }

    // No duplicate — create source in a single transaction
    const sourceId = generateSourceId();
    const now = new Date().toISOString();

    const sourceData = await withTransaction(async (tx) => {
      if (!(await sessionStillOpen(tx, sessionId, user.id))) return null;

      // Step 1: Create source record
      const [created] = await tx.insert(sourcesCurrentSchema).values({
        id: sourceId,
        type: 'screenshot',
        uri: blobUrl,
        hash: { sha1: sha1Hash },
        ocrText: null,
        lang: 'en',
        meta: {
          uploadInfo: {
            sessionId,
            originalName,
            fileSize,
            mimeType,
            storedPath: blobUrl,
            storageType: 'vercel-blob' as const,
            ocrStatus: 'pending',
            uploadedAt: now,
          }
        },
        userId: user.id,
        createdAt: now,
        updatedAt: now,
      }).returning();

      // Step 2: Final in-txn read of processingStarted / siblings immediately
      // before setting status so either Start or this register can commit first
      // and the late row still lands as `queued` when the session is started.
      const [statusSession] = await tx.select({ meta: uploadSessions.meta })
        .from(uploadSessions)
        .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)))
        .limit(1);
      const alreadyStarted = await sessionAlreadyStarted(
        tx,
        sessionId,
        user.id,
        statusSession?.meta,
        created.id,
      );
      const processingStatus = alreadyStarted ? 'queued' : 'uploaded';

      await tx.update(sourcesCurrentSchema)
        .set({ processingStatus, updatedAt: now })
        .where(eq(sourcesCurrentSchema.id, created.id));

      // Step 3: Atomically increment session count
      await tx.update(uploadSessions)
        .set({ completedCount: sql`${uploadSessions.completedCount} + 1` })
        .where(eq(uploadSessions.id, sessionId));

      // Step 4: Rebuild uploadedFiles from this caller's sources in the session.
      // Owner-scoped for the same reason as the duplicate branch above: the
      // session id alone does not establish who owns a source row. Re-read meta
      // so a concurrent Start's `processingStarted` flag is not clobbered.
      const sessionSources = await tx.select({ id: sourcesCurrentSchema.id })
        .from(sourcesCurrentSchema)
        .where(and(
          eq(sourcesCurrentSchema.userId, user.id),
          sql`json_extract(${sourcesCurrentSchema.meta}, '$.uploadInfo.sessionId') = ${sessionId}`
        ));

      const [freshSession] = await tx.select({ meta: uploadSessions.meta })
        .from(uploadSessions)
        .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)))
        .limit(1);
      const freshMeta = freshSession?.meta;
      const allSourceIds = sessionSources.map((s: { id: string }) => s.id);
      await tx.update(uploadSessions)
        .set({
          meta: {
            ...(freshMeta ?? { uploadedFiles: [], errors: [] }),
            uploadedFiles: allSourceIds,
            errors: freshMeta?.errors ?? [],
          },
        })
        .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)));

      return { created, queued: alreadyStarted };
    });

    if (!sourceData) {
      return rejectClosedSession(blobUrl);
    }

    if (sourceData.queued) {
      scheduleQueueDispatch('register-late');
    }

    return NextResponse.json({
      status: 'success',
      sourceId: sourceData.created.id,
      blobUrl,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('[Mass Upload Register] Request failed');
    return NextResponse.json(
      { status: 'error', message: error instanceof Error ? error.message : 'Failed to register upload', timestamp: new Date().toISOString() },
      { status: 500 }
    );
  }
}
