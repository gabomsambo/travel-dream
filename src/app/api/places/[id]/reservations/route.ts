import { NextRequest, NextResponse } from 'next/server';
import { createReservation } from '@/lib/db-mutations';
import { NotFoundError } from '@/lib/db-utils';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { z } from 'zod';
import { httpUrlSchema } from '@/lib/http-url';

export const runtime = 'nodejs';

const dropEmpty = (val: unknown) =>
  val && typeof val === 'object' && !Array.isArray(val)
    ? Object.fromEntries(Object.entries(val).filter(([, v]) => v !== null && v !== ''))
    : val

const ReservationSchema = z.preprocess(dropEmpty, z.object({
  reservationDate: z.string().max(500).regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)'),
  reservationTime: z.string().max(500).optional(),
  confirmationNumber: z.string().max(500).optional(),
  status: z.enum(['confirmed', 'pending', 'cancelled', 'completed']).optional(),
  partySize: z.number().int().positive().optional(),
  bookingPlatform: z.string().max(500).optional(),
  bookingUrl: httpUrlSchema.optional(),
  specialRequests: z.string().max(1000).optional(),
  totalCost: z.string().max(500).optional(),
  notes: z.string().max(1000).optional(),
}));

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuthForApi();
    const { id: placeId } = await params;
    const body = await request.json();

    const validatedData = ReservationSchema.parse(body);

    const reservation = await createReservation({
      placeId,
      ...validatedData,
    }, user.id);

    return NextResponse.json({
      status: 'success',
      reservation,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          status: 'error',
          message: 'Validation failed',
          errors: error.errors,
        },
        { status: 400 }
      );
    }
    if (error instanceof NotFoundError) {
      return NextResponse.json(
        { status: 'error', message: 'Place not found' },
        { status: 404 }
      );
    }

    console.error('Reservation creation error:', error);
    return NextResponse.json(
      {
        status: 'error',
        message: 'Request failed',
      },
      { status: 500 }
    );
  }
}
