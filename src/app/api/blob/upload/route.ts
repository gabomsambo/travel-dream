import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { ALLOWED_IMAGE_MIME_TYPES, isSafeBlobPathname } from '@/lib/image-upload';
import { reserveSpend, SpendLimitError } from '@/lib/spend-guard';

export const runtime = 'nodejs';

const INVALID_UPLOAD_PATH = 'Invalid upload path';

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireAuthForApi();
    const body = (await request.json()) as HandleUploadBody;

    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        // `pathname` is the client-proposed destination key. Callers build it
        // from user-supplied filenames, so refuse traversal-shaped keys before
        // minting a token.
        if (!isSafeBlobPathname(pathname)) {
          throw new Error(INVALID_UPLOAD_PATH);
        }
        // Reserve the full token size before Vercel can accept the upload; the
        // browser's declared file size is not an authorization boundary.
        await reserveSpend('blob-bytes', user.id, 10 * 1024 * 1024);

        return {
          allowedContentTypes: ALLOWED_IMAGE_MIME_TYPES,
          maximumSizeInBytes: 10 * 1024 * 1024, // 10MB max
          tokenPayload: JSON.stringify({
            userId: user.id,
            uploadedAt: new Date().toISOString(),
          }),
        };
      },
      onUploadCompleted: async ({ tokenPayload }) => {
        console.log('[Blob Upload] Completed:', { tokenPayload });
      },
    });

    return NextResponse.json(jsonResponse);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof SpendLimitError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.code === 'limit' ? 429 : 503 },
      );
    }
    if (error instanceof Error && error.message === INVALID_UPLOAD_PATH) {
      return NextResponse.json({ error: INVALID_UPLOAD_PATH }, { status: 500 });
    }
    console.error('[Blob Upload] Error:', error);
    return NextResponse.json(
      { error: 'Request failed' },
      { status: 500 }
    );
  }
}
