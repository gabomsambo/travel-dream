import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateRows, preparePlacesForImport } from '@/lib/import-service';
import { batchCreatePlaces } from '@/lib/db-mutations';
import { NotFoundError } from '@/lib/db-utils';
import type { ColumnMapping, ImportOptions, ImportResult } from '@/types/import';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';

export const runtime = 'nodejs';

const ExecuteRequestSchema = z.object({
  rows: z.array(z.array(z.string().max(8192)).max(100)).max(5000),
  mappings: z.array(z.object({
    sourceColumn: z.string().max(500),
    sourceIndex: z.number(),
    targetField: z.string().max(500).nullable(),
    confidence: z.number(),
  })).max(100),
  options: z.object({
    confidentMode: z.boolean(),
    targetStatus: z.enum(['inbox', 'library']),
    collectionId: z.string().max(500).optional(),
    template: z.enum(['auto', 'travel-dreams', 'notion', 'airtable', 'google-sheets']),
  }),
  confirmedRowIndices: z.array(z.number()).max(5000).optional(),
});

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const body = await request.json();

    const validated = ExecuteRequestSchema.safeParse(body);
    if (!validated.success) {
      return NextResponse.json(
        {
          status: 'error',
          message: 'Invalid request data',
          errors: validated.error.errors.map(e => ({
            field: e.path.join('.'),
            message: e.message,
          })),
        },
        { status: 400 }
      );
    }

    const { rows, mappings, options, confirmedRowIndices } = validated.data;

    const hasNameMapping = mappings.some(m => m.targetField === 'name');
    if (!hasNameMapping) {
      return NextResponse.json(
        { status: 'error', message: 'Name column must be mapped' },
        { status: 400 }
      );
    }

    const { valid, invalid } = validateRows(rows, mappings as ColumnMapping[]);

    if (valid.length === 0) {
      return NextResponse.json(
        {
          status: 'error',
          message: 'No valid rows to import',
          validationErrors: invalid.map(row => ({
            row: row.rowNumber,
            errors: row.errors,
          })),
        },
        { status: 400 }
      );
    }

    const confirmedSet = confirmedRowIndices
      ? new Set(confirmedRowIndices)
      : undefined;

    const placesToCreate = preparePlacesForImport(
      valid,
      options as ImportOptions,
      confirmedSet
    );

    const createResult = await batchCreatePlaces(
      placesToCreate.map(p => p.data),
      user.id,
      {
        collectionId: options.collectionId,
        defaultStatus: options.confidentMode ? undefined : 'inbox',
      }
    );

    const toLibrary = placesToCreate.filter(p => p.toLibrary).length;
    const toInbox = createResult.success.length - toLibrary;

    const result: ImportResult = {
      success: true,
      total: rows.length,
      created: createResult.success.length,
      toLibrary,
      toInbox,
      failed: invalid.length + createResult.failed.length,
      errors: [
        ...invalid.map(row => ({
          row: row.rowNumber,
          error: row.errors.map(e => `${e.field}: ${e.message}`).join('; '),
        })),
        ...createResult.failed.map(f => {
          console.error('[API /import/execute] Row import failed:', f.error);
          return {
            row: placesToCreate[f.index]?.rowNumber || f.index + 2,
            error: 'Could not import this row',
          };
        }),
      ],
      placeIds: createResult.success.map(p => p.id),
    };

    return NextResponse.json({
      status: 'success',
      result,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { status: 'error', message: 'Authentication required' },
        { status: 401 }
      );
    }
    if (error instanceof NotFoundError) {
      return NextResponse.json(
        { status: 'error', message: 'Target collection not found' },
        { status: 404 }
      );
    }
    console.error('[API /import/execute] Error:', error);
    return NextResponse.json(
      {
        status: 'error',
        message: 'Request failed',
      },
      { status: 500 }
    );
  }
}
