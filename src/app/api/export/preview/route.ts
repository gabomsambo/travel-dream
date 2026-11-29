import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCollectionById, getPlacesInCollection, getPlacesByStatus, searchPlaces } from '@/lib/db-queries';
import { getFieldsForPreset } from '@/lib/export-field-metadata';
import type { PreviewResponse } from '@/types/export';
import type { Place } from '@/types/database';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';

const PreviewRequestSchema = z.object({
  scope: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('collection'),
      collectionId: z.string().max(500).min(1)
    }),
    z.object({
      type: z.literal('library'),
      filters: z.object({
        status: z.enum(['library', 'inbox', 'archived']).optional(),
        city: z.string().max(500).optional(),
        country: z.string().max(500).optional(),
        kind: z.string().max(500).optional(),
        tags: z.array(z.string().max(100)).max(100).optional(),
        vibes: z.array(z.string().max(100)).max(100).optional(),
        hasCoords: z.boolean().optional(),
        minRating: z.number().min(0).max(5).optional(),
        searchText: z.string().max(500).optional()
      }).optional()
    }),
    z.object({
      type: z.literal('selected'),
      placeIds: z.array(z.string().max(200).min(1)).max(5000)
    })
  ]),
  preset: z.enum(['minimal', 'standard', 'complete', 'custom']).default('standard'),
  customFields: z.array(z.string().max(100)).max(100).optional()
});

function computeStats(places: Place[]): PreviewResponse['stats'] {
  const byKind: Record<string, number> = {};
  const byCity: Record<string, number> = {};
  const byCountry: Record<string, number> = {};

  places.forEach(place => {
    if (place.kind) {
      byKind[place.kind] = (byKind[place.kind] || 0) + 1;
    }
    if (place.city) {
      byCity[place.city] = (byCity[place.city] || 0) + 1;
    }
    if (place.country) {
      byCountry[place.country] = (byCountry[place.country] || 0) + 1;
    }
  });

  return { byKind, byCity, byCountry };
}

function estimateFileSize(count: number, fieldCount: number): number {
  const avgBytesPerField = 50;
  return count * fieldCount * avgBytesPerField;
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const { searchParams } = new URL(request.url);

    const scopeParam = searchParams.get('scope');
    const presetParam = searchParams.get('preset') || 'standard';
    const customFieldsParam = searchParams.get('customFields');

    if (!scopeParam) {
      return NextResponse.json({
        success: false,
        error: 'Missing scope parameter'
      }, { status: 400 });
    }

    let scopeData;
    try {
      scopeData = JSON.parse(scopeParam);
    } catch {
      return NextResponse.json({
        success: false,
        error: 'Invalid scope JSON'
      }, { status: 400 });
    }

    const customFields = customFieldsParam ? JSON.parse(customFieldsParam) : undefined;

    const validation = PreviewRequestSchema.safeParse({
      scope: scopeData,
      preset: presetParam,
      customFields
    });

    if (!validation.success) {
      return NextResponse.json({
        success: false,
        error: 'Invalid request parameters',
        details: validation.error.errors
      }, { status: 400 });
    }

    const { scope, preset } = validation.data;

    let allPlaces: Place[] = [];

    switch (scope.type) {
      case 'collection': {
        // The scoped places query matches nothing for a foreign collection,
        // so check the collection itself instead of previewing emptiness.
        const collection = await getCollectionById(scope.collectionId, user.id);
        if (!collection) {
          return NextResponse.json({
            success: false,
            error: 'Collection not found'
          }, { status: 404 });
        }
        allPlaces = await getPlacesInCollection(scope.collectionId, user.id);
        break;
      }

      case 'library':
        if (scope.filters) {
          allPlaces = await searchPlaces({
            userId: user.id,
            text: scope.filters.searchText,
            city: scope.filters.city,
            country: scope.filters.country,
            kind: scope.filters.kind,
            tags: scope.filters.tags,
            vibes: scope.filters.vibes,
            status: scope.filters.status,
            minRating: scope.filters.minRating,
            hasCoords: scope.filters.hasCoords
          });
        } else {
          allPlaces = await getPlacesByStatus('library', user.id);
        }
        break;

      case 'selected':
        if (scope.placeIds.length === 0) {
          return NextResponse.json({
            success: true,
            count: 0,
            preview: [],
            stats: { byKind: {} },
            estimatedSize: 0
          });
        }
        const { db } = await import('@/db');
        const { places } = await import('@/db/schema');
        const { inArray, and, eq } = await import('drizzle-orm');
        allPlaces = await db
          .select()
          .from(places)
          .where(and(
            inArray(places.id, scope.placeIds),
            eq(places.userId, user.id)
          ));
        if (scope.placeIds.length > 0 && allPlaces.length === 0) {
          return NextResponse.json({
            success: false,
            error: 'No places found'
          }, { status: 404 });
        }
        break;
    }

    const count = allPlaces.length;
    const preview = allPlaces.slice(0, 5);
    const stats = computeStats(allPlaces);

    const fieldCount = customFields
      ? customFields.length
      : getFieldsForPreset(preset, customFields).length;
    const estimatedSize = estimateFileSize(count, fieldCount);

    const response: PreviewResponse = {
      success: true,
      count,
      preview,
      stats,
      estimatedSize
    };

    return NextResponse.json(response);

  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({
        success: false,
        error: 'Authentication required',
        count: 0,
        preview: [],
        stats: { byKind: {} },
        estimatedSize: 0
      }, { status: 401 });
    }
    console.error('Preview error:', error);

    return NextResponse.json({
      success: false,
      error: 'Request failed',
      count: 0,
      preview: [],
      stats: { byKind: {} },
      estimatedSize: 0
    }, { status: 500 });
  }
}
