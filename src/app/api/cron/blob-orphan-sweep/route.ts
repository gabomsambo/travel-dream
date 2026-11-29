import { NextRequest, NextResponse } from 'next/server';
import { sweepUnregisteredUserUploads } from '@/lib/blob-orphan-sweep';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await sweepUnregisteredUserUploads();
    return NextResponse.json(result);
  } catch {
    // Store/API errors can contain object paths; keep Blob metadata out of logs.
    console.error('[Blob Orphan Sweep] Request failed');
    return NextResponse.json({ error: 'Blob orphan sweep failed' }, { status: 500 });
  }
}
