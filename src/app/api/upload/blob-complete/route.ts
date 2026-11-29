import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandling, generateSourceId } from '@/lib/db-utils';
import { createSource } from '@/lib/db-mutations';
import { uploadSessions } from '@/db/schema';
// TODO(tenant-db): migrate to `forUser(user.id)` from '@/lib/tenant-db'.
// Not migrated in the change that introduced the accessor: creates an upload
// session under a client-supplied id, then writes sources in a transaction.
// See AGENTS.md § Multi-Tenancy for the rule this exemption suspends.
// eslint-disable-next-line no-restricted-imports -- unmigrated; see the TODO above
import { db } from '@/db';
import { eq, sql } from 'drizzle-orm';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { BLOB_URL_REJECTED_MESSAGE } from '@/lib/blob-url';
import { isUserBlobUrl } from '@/lib/blob-ownership';

export const runtime = 'nodejs';

interface BlobCompleteRequest {
  sessionId: string;
  blobUrl: string;
  originalName: string;
  fileSize: number;
  mimeType: string;
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const body = await request.json() as BlobCompleteRequest;
    const { sessionId, blobUrl, originalName, fileSize, mimeType } = body;

    if (!blobUrl || !sessionId) {
      return NextResponse.json(
        { status: 'error', message: 'Missing required fields' },
        { status: 400 }
      );
    }

    // Pin the caller-supplied URL to the blob store before it is stored
    if (!isUserBlobUrl(blobUrl, user.id)) {
      return NextResponse.json(
        { status: 'error', message: BLOB_URL_REJECTED_MESSAGE },
        { status: 400 }
      );
    }

    const sourceId = generateSourceId();

    // Validate/create session. An existing session must belong to the caller —
    // otherwise this appends the caller's uploads to another user's session.
    let session = await db.select()
      .from(uploadSessions)
      .where(eq(uploadSessions.id, sessionId))
      .get();

    if (session && session.userId !== user.id) {
      return NextResponse.json(
        { status: 'error', message: 'Forbidden' },
        { status: 403 }
      );
    }

    if (!session) {
      const newSession = {
        id: sessionId,
        userId: user.id,
        startedAt: new Date().toISOString(),
        fileCount: 1,
        completedCount: 0,
        failedCount: 0,
        status: 'active' as const,
        meta: {
          uploadedFiles: [],
          processingQueue: [],
          errors: []
        }
      };

      await db.insert(uploadSessions).values(newSession);
      session = newSession;
    }

    // Create source record with blob URL
    const sourceData = await withErrorHandling(async () => {
      return await createSource({
        type: 'screenshot',
        uri: blobUrl, // Store the Vercel Blob URL directly
        hash: {
          sha1: `blob_${sourceId}` // Will be computed if needed later
        },
        ocrText: null,
        lang: 'en',
        meta: {
          uploadInfo: {
            sessionId,
            originalName,
            fileSize,
            mimeType,
            storedPath: blobUrl,
            storageType: 'vercel-blob', // Mark as blob storage
            ocrStatus: 'pending',
            uploadedAt: new Date().toISOString(),
          }
        }
      }, user.id);
    }, 'createSourceFromBlob');

    // Update session with atomic operations to prevent race conditions
    await withErrorHandling(async () => {
      await db.transaction(async (tx) => {
        // Step 1: Atomic increment (no stale data issue)
        await tx.update(uploadSessions)
          .set({
            completedCount: sql`${uploadSessions.completedCount} + 1`
          })
          .where(eq(uploadSessions.id, sessionId));

        // Step 2: Re-fetch session with updated count to get fresh metadata
        const updatedSession = await tx.select()
          .from(uploadSessions)
          .where(eq(uploadSessions.id, sessionId))
          .get();

        // Step 3: Append to arrays with fresh data (within same transaction)
        await tx.update(uploadSessions)
          .set({
            meta: {
              uploadedFiles: [...(updatedSession?.meta?.uploadedFiles || []), sourceData.id],
              processingQueue: [...(updatedSession?.meta?.processingQueue || []), sourceData.id],
              errors: updatedSession?.meta?.errors || []
            }
          })
          .where(eq(uploadSessions.id, sessionId));
      });
    }, 'updateSessionAfterBlob');

    return NextResponse.json({
      status: 'success',
      sourceId: sourceData.id,
      blobUrl,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('[Blob Complete] Request failed');

    return NextResponse.json(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to complete upload',
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}
