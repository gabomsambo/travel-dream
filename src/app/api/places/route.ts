import { NextRequest, NextResponse } from 'next/server';
import { searchPlaces } from '@/lib/db-queries';
import { createPlace } from '@/lib/db-mutations';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { z } from 'zod';
import { PLACE_KINDS, PLACE_STATUSES } from '@/types/database';
import { httpUrlSchema } from '@/lib/http-url';

export const dynamic = 'force-dynamic';

const CreatePlaceSchema = z.object({
  name: z.string().max(200).min(1, 'Name is required'),
  kind: z.enum(PLACE_KINDS),
  status: z.enum(PLACE_STATUSES).default('library'),
  description: z.string().max(1000).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  country: z.string().max(100).nullable().optional(),
  admin: z.string().max(100).nullable().optional(),
  address: z.string().max(500).nullable().optional(),
  googlePlaceId: z.string().max(200).nullable().optional(),
  coords: z.object({
    lat: z.number(),
    lon: z.number()
  }).nullable().optional(),
  tags: z.array(z.string().max(100)).max(100).nullable().optional(),
  vibes: z.array(z.string().max(100)).max(100).nullable().optional(),
  activities: z.array(z.string().max(100)).max(100).nullable().optional(),
  cuisine: z.array(z.string().max(100)).max(100).nullable().optional(),
  amenities: z.array(z.string().max(100)).max(100).nullable().optional(),
  website: httpUrlSchema.nullable().optional().or(z.literal('')).or(z.null()),
  phone: z.string().max(50).nullable().optional(),
  hours: z.record(z.string().max(500)).nullable().optional(),
  price_level: z.string().max(50).nullable().optional(),
  best_time: z.string().max(100).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  confidence: z.number().default(1.0),
});

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const searchParams = request.nextUrl.searchParams;

    const searchQuery = searchParams.get('search') || undefined;
    const status = searchParams.get('status') || undefined;
    const city = searchParams.get('city') || undefined;
    const country = searchParams.get('country') || undefined;
    const kind = searchParams.get('kind') || undefined;
    const tags = searchParams.get('tags')?.split(',').filter(Boolean) || undefined;
    const vibes = searchParams.get('vibes')?.split(',').filter(Boolean) || undefined;
    const minRating = searchParams.get('minRating')
      ? Number(searchParams.get('minRating'))
      : undefined;
    const hasCoords = searchParams.get('hasCoords') === 'true' ? true : undefined;
    const limit = searchParams.get('limit')
      ? Number(searchParams.get('limit'))
      : undefined;

    const places = await searchPlaces({
      userId: user.id,
      text: searchQuery,
      status,
      city,
      country,
      kind,
      tags,
      vibes,
      minRating,
      hasCoords,
      limit,
    });

    return NextResponse.json({
      places,
      count: places.length,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('Error fetching places:', error);
    return NextResponse.json(
      {
        error: 'Failed to fetch places',
        message: 'Request failed',
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const body = await request.json();
    const validated = CreatePlaceSchema.parse(body);

    const placeData = {
      name: validated.name,
      kind: validated.kind,
      status: validated.status,
      description: validated.description || null,
      city: validated.city || null,
      country: validated.country || null,
      admin: validated.admin || null,
      address: validated.address || null,
      googlePlaceId: validated.googlePlaceId || null,
      coords: validated.coords || null,
      tags: validated.tags || null,
      vibes: validated.vibes || null,
      activities: validated.activities || null,
      cuisine: validated.cuisine || null,
      amenities: validated.amenities || null,
      website: validated.website || null,
      phone: validated.phone || null,
      hours: validated.hours ?? null,
      price_level: validated.price_level || null,
      best_time: validated.best_time || null,
      notes: validated.notes || null,
      confidence: validated.confidence,
    };

    const place = await createPlace(placeData, user.id);

    return NextResponse.json(place, { status: 201 });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Validation failed', details: error.errors },
        { status: 400 }
      );
    }
    console.error('Failed to create place:', error);
    return NextResponse.json(
      { error: 'Failed to create place' },
      { status: 500 }
    );
  }
}
