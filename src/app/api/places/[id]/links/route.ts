import { NextRequest, NextResponse } from 'next/server';
import { createPlaceLink } from '@/lib/db-mutations';
import { NotFoundError } from '@/lib/db-utils';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { z } from 'zod';
import { httpUrlSchema } from '@/lib/http-url';

export const runtime = 'nodejs';

const LinkSchema = z.object({
  url: httpUrlSchema,
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  type: z.enum(['website', 'social', 'booking', 'review', 'article']).optional(),
  platform: z.string().max(100).optional(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuthForApi();
    const { id: placeId } = await params;
    const body = await request.json();

    const validatedData = LinkSchema.parse(body);

    const link = await createPlaceLink({
      placeId,
      ...validatedData,
    }, user.id);

    return NextResponse.json({
      status: 'success',
      link,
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

    console.error('Link creation error:', error);
    return NextResponse.json(
      {
        status: 'error',
        message: 'Request failed',
      },
      { status: 500 }
    );
  }
}
