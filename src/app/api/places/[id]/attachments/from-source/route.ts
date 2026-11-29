import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import type { AttributionMeta } from '@/db/schema/attachments';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { attachPhotoFromSource } from '@/lib/place-photos';
import { isGooglePhotoName } from '@/lib/google-photo-name';

export const runtime = 'nodejs';

const MAX_URL_LENGTH = 2048;

const boundedText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.slice(0, max) : value),
    z.string().max(max),
  );

const GoogleAttributionSchema = z.object({
  kind: z.literal('google_places'),
  authorAttributions: z
    .array(
      z.object({
        displayName: boundedText(500),
        uri: z.string().max(MAX_URL_LENGTH),
        photoUri: z.string().max(MAX_URL_LENGTH).optional(),
      }),
    )
    .default([]),
});

const WikimediaAttributionSchema = z.object({
  kind: z.literal('wikimedia'),
  authorText: boundedText(2000),
  licenseShortName: boundedText(500),
  licenseUrl: z.string().max(MAX_URL_LENGTH),
  descriptionUrl: z.string().max(MAX_URL_LENGTH),
});

const PexelsAttributionSchema = z.object({
  kind: z.literal('pexels'),
  photographer: boundedText(500),
  photographerUrl: z.string().max(MAX_URL_LENGTH),
  photoUrl: z.string().max(MAX_URL_LENGTH),
});

const AttributionSchema = z.discriminatedUnion('kind', [
  GoogleAttributionSchema,
  WikimediaAttributionSchema,
  PexelsAttributionSchema,
]);

const BodySchema = z.object({
  source: z.enum(['google_places', 'wikimedia', 'pexels']),
  sourceId: z.string().max(MAX_URL_LENGTH).min(1),
  thumbnailUrl: z.string().max(MAX_URL_LENGTH).url().nullable(),
  fullUrl: z.string().max(MAX_URL_LENGTH).url().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  attribution: AttributionSchema,
  caption: boundedText(4000).optional(),
  primary: z.enum(['if-first', 'always']).optional(),
}).superRefine((body, ctx) => {
  if (body.source === 'google_places' && !isGooglePhotoName(body.sourceId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sourceId'], message: 'Invalid Google photo name' });
  }
});

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireAuthForApi();
    const { id: placeId } = await ctx.params;
    const json = await request.json();
    const body = BodySchema.parse(json);

    const result = await attachPhotoFromSource(user.id, placeId, {
      source: body.source,
      sourceId: body.sourceId,
      thumbnailUrl: body.thumbnailUrl,
      fullUrl: body.fullUrl,
      width: body.width,
      height: body.height,
      caption: body.caption,
      attribution: body.attribution as AttributionMeta,
    }, body.primary);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json({
      status: 'success',
      attachment: result.attachment,
      deduped: result.deduped,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Validation failed', details: error.errors },
        { status: 400 },
      );
    }
    console.error('[from-source] error:', error);
    return NextResponse.json(
      { error: 'Request failed' },
      { status: 500 },
    );
  }
}
