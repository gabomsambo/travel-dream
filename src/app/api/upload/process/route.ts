import { NextRequest, NextResponse } from 'next/server';
// TODO(tenant-db): migrate to `forUser(user.id)` from '@/lib/tenant-db'.
// See AGENTS.md § Multi-Tenancy for the rule this exemption suspends.
// eslint-disable-next-line no-restricted-imports -- unmigrated; see the TODO above
import { db } from '@/db';
import { sources } from '@/db/schema';
import { eq, and } from 'drizzle-orm';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const { searchParams } = new URL(request.url);
    const sourceId = searchParams.get('sourceId');

    if (!sourceId) {
      return NextResponse.json(
        { status: 'error', message: 'Source ID required' },
        { status: 400 }
      );
    }

    // Scoped to the caller — otherwise this returns another user's OCR text
    const source = await db.select()
      .from(sources)
      .where(and(eq(sources.id, sourceId), eq(sources.userId, user.id)))
      .get();

    if (!source) {
      return NextResponse.json(
        { status: 'error', message: 'Source not found' },
        { status: 404 }
      );
    }

    const uploadInfo = (source.meta as any)?.uploadInfo;
    const ocrStatus = uploadInfo?.ocrStatus || 'unknown';

    return NextResponse.json({
      status: 'success',
      sourceId: source.id,
      ocrStatus,
      ocrText: source.ocrText,
      confidence: uploadInfo?.ocrConfidence,
      hasText: !!source.ocrText,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('OCR status API error:', error);

    return NextResponse.json(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to get OCR status',
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}
