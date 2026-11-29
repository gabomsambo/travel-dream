import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { ALLOWED_IMAGE_MIME_TYPES, isSafeBlobPathname } from '@/lib/image-upload';
import { reserveSpend, SpendLimitError } from '@/lib/spend-guard';
import { isAllowedBlobUrl } from '@/lib/blob-url';
import { isUserBlobPathname, MAX_BLOB_UPLOAD_BYTES, userBlobPrefix } from '@/lib/blob-ownership';

export const runtime = 'nodejs';

export async function GET(): Promise<NextResponse> {
  try {
    const user = await requireAuthForApi();
    return NextResponse.json(
      { prefix: userBlobPrefix(user.id) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    return NextResponse.json({ error: 'Could not prepare image upload' }, { status: 500 });
  }
}

function userIdFromTokenPayload(tokenPayload: string | null | undefined): string | null {
  if (!tokenPayload) return null;
  try {
    const parsed: unknown = JSON.parse(tokenPayload);
    if (typeof parsed !== 'object' || parsed === null || !('userId' in parsed)) return null;
    return typeof parsed.userId === 'string' && parsed.userId.length > 0 ? parsed.userId : null;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const body = (await request.json()) as HandleUploadBody;

    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        // `pathname` is the client-proposed destination key. Callers build it
        // from user-supplied filenames, so refuse traversal-shaped keys before
        // minting a token.
        const user = await requireAuthForApi();
        if (!isSafeBlobPathname(pathname) || !isUserBlobPathname(pathname, user.id)) {
          throw new Error('Invalid upload path');
        }
        // Reserve both the upload count and the full token size. The browser's
        // declared file size is not an authorization boundary.
        await reserveSpend('blob-uploads', user.id);
        await reserveSpend('blob-bytes', user.id, MAX_BLOB_UPLOAD_BYTES);

        return {
          allowedContentTypes: ALLOWED_IMAGE_MIME_TYPES,
          maximumSizeInBytes: MAX_BLOB_UPLOAD_BYTES,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify({
            userId: user.id,
            uploadedAt: new Date().toISOString(),
          }),
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        // This callback is sent by Vercel, without the browser's session. The
        // SDK validates the callback; enforce its token owner against the key.
        const userId = userIdFromTokenPayload(tokenPayload);
        if (
          !userId ||
          !isUserBlobPathname(blob.pathname, userId) ||
          !isAllowedBlobUrl(blob.url)
        ) {
          throw new Error('Invalid upload completion');
        }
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
    // Error messages from Blob SDK calls may include a pathname or URL.
    console.error('[Blob Upload] Request failed');
    return NextResponse.json(
      { error: 'Upload could not be authorized' },
      { status: error instanceof Error && error.message === 'Invalid upload path' ? 400 : 500 }
    );
  }
}
