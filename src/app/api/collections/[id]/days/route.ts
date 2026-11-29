import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCollectionById, getOwnedPlaceIds } from '@/lib/db-queries';
import { saveDayBuckets, saveUnscheduledPlaces } from '@/lib/db-mutations';
import { NotFoundError } from '@/lib/db-utils';
import { DayBucketSchema } from '@/types/database';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';

const UpdateDaysSchema = z.object({
  dayBuckets: DayBucketSchema.array().max(5000),
  unscheduledPlaceIds: z.array(z.string().max(200)).max(5000),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuthForApi();
    const { id } = await params;
    const collection = await getCollectionById(id, user.id);

    if (!collection) {
      return NextResponse.json(
        { status: 'error', message: 'Collection not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      status: 'success',
      dayBuckets: collection.dayBuckets || [],
      unscheduledPlaceIds: collection.unscheduledPlaceIds || [],
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('Error fetching day buckets:', error);
    return NextResponse.json(
      { status: 'error', message: 'Failed to fetch day buckets' },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuthForApi();
    const { id } = await params;
    const body = await request.json();

    console.log('[API PATCH /days] Collection ID:', id);
    console.log('[API PATCH /days] Request body:', JSON.stringify(body, null, 2));

    const { dayBuckets, unscheduledPlaceIds } = UpdateDaysSchema.parse(body);

    console.log('[API PATCH /days] Parsed day buckets count:', dayBuckets.length);
    console.log('[API PATCH /days] Parsed unscheduled IDs count:', unscheduledPlaceIds.length);

    // The buckets are stored as JSON on the caller's own row, so a foreign
    // place id would otherwise be recorded without ever failing.
    const namedPlaceIds = [
      ...dayBuckets.flatMap((b) => b.placeIds),
      ...unscheduledPlaceIds,
    ];
    const owned = await getOwnedPlaceIds(namedPlaceIds, user.id);
    if (owned.size !== new Set(namedPlaceIds).size) {
      return NextResponse.json(
        { status: 'error', message: 'Place not found' },
        { status: 404 }
      );
    }

    await saveDayBuckets(id, dayBuckets, user.id);
    await saveUnscheduledPlaces(id, unscheduledPlaceIds, user.id);

    console.log('[API PATCH /days] Save operations completed successfully');

    return NextResponse.json({
      status: 'success',
      message: 'Day buckets updated successfully',
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof z.ZodError) {
      console.error('[API PATCH /days] Validation error:', error.errors);
      return NextResponse.json(
        { status: 'error', errors: error.errors },
        { status: 400 }
      );
    }
    if (error instanceof NotFoundError) {
      return NextResponse.json(
        { status: 'error', message: 'Collection not found' },
        { status: 404 }
      );
    }
    console.error('[API PATCH /days] Error updating day buckets:', error);
    return NextResponse.json(
      { status: 'error', message: 'Failed to update day buckets' },
      { status: 500 }
    );
  }
}
