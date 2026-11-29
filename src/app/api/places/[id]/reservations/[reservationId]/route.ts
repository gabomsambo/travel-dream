import { NextRequest, NextResponse } from 'next/server';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { getPlaceById } from '@/lib/db-queries';
import { NotFoundError } from '@/lib/db-utils';
import { z } from 'zod';
import { httpUrlSchema } from '@/lib/http-url';

const emptyToNull = (val: unknown) => (val === '' ? null : val)

const ReservationUpdateSchema = z.object({
  reservationDate: z.string().max(500).optional(),
  reservationTime: z.string().max(500).nullable().optional(),
  confirmationNumber: z.string().max(200).nullable().optional(),
  bookingPlatform: z.string().max(100).nullable().optional(),
  status: z.enum(['confirmed', 'pending', 'cancelled', 'completed']).optional(),
  notes: z.string().max(1000).nullable().optional(),
  partySize: z.number().int().positive().nullable().optional(),
  bookingUrl: z.preprocess(emptyToNull, httpUrlSchema.nullable().optional()),
  specialRequests: z.string().max(1000).nullable().optional(),
  totalCost: z.string().max(50).nullable().optional(),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; reservationId: string }> }
) {
  try {
    const user = await requireAuthForApi();
    const { id: placeId, reservationId } = await params;
    const body = await request.json();

    const validation = ReservationUpdateSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { status: 'error', message: 'Invalid data' },
        { status: 400 }
      );
    }

    // The update is scoped through the reservation's own place, so the
    // [id] segment would otherwise be ignored entirely.
    const place = await getPlaceById(placeId, user.id);
    if (!place) {
      return NextResponse.json(
        { status: 'error', message: 'Place not found' },
        { status: 404 }
      );
    }

    const { updateReservation } = await import('@/lib/db-mutations');
    const updated = await updateReservation(reservationId, validation.data, user.id, placeId);

    return NextResponse.json({
      status: 'success',
      reservation: updated,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof NotFoundError) {
      return NextResponse.json(
        { status: 'error', message: 'Reservation not found' },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { status: 'error', message: 'Failed to update reservation' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; reservationId: string }> }
) {
  try {
    const user = await requireAuthForApi();
    const { id: placeId, reservationId } = await params;
    const { deleteReservation } = await import('@/lib/db-mutations');

    // The delete is scoped through the reservation's own place, so the
    // [id] segment would otherwise be ignored entirely.
    const place = await getPlaceById(placeId, user.id);
    if (!place) {
      return NextResponse.json(
        { status: 'error', message: 'Place not found' },
        { status: 404 }
      );
    }
    await deleteReservation(reservationId, user.id, placeId);

    return NextResponse.json({
      status: 'success',
      message: 'Reservation deleted',
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof NotFoundError) {
      return NextResponse.json(
        { status: 'error', message: 'Reservation not found' },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { status: 'error', message: 'Failed to delete reservation' },
      { status: 500 }
    );
  }
}
