import { NextRequest, NextResponse } from 'next/server';
import { ocrServiceServer } from '@/lib/ocr-service-server';
import { withErrorHandling } from '@/lib/db-utils';
// TODO(tenant-db): migrate to `forUser(user.id)` from '@/lib/tenant-db'.
// Not migrated in the change that introduced the accessor: the biggest file in
// the group: fifteen queries across the OCR pipeline.
// See AGENTS.md § Multi-Tenancy for the rule this exemption suspends.
// eslint-disable-next-line no-restricted-imports -- unmigrated; see the TODO above
import { db } from '@/db';
import { sources, uploadSessions } from '@/db/schema';
import { sourcesCurrentSchema } from '@/db/schema/sources-current';
import { eq, and } from 'drizzle-orm';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { llmExtractionService } from '@/lib/llm-extraction-service';
import { batchCreatePlacesFromExtractions } from '@/lib/db-mutations';
import { z } from 'zod';
import { isAllowedBlobUrl } from '@/lib/blob-url';

export const runtime = 'nodejs';
export const maxDuration = 300; // 5 minutes for OCR processing

const MAX_SOURCE_IDS = 20;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const requestSchema = z.object({
  sourceIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_SOURCE_IDS),
  sessionId: z.string().min(1).max(128).optional(),
}).strict();

async function readBlobImage(url: string): Promise<Buffer> {
  if (!isAllowedBlobUrl(url)) throw new Error('Image URL is not an allowed Blob URL');

  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Failed to fetch image: ${response.status}`);
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('image/')) {
    throw new Error('Blob is not an image');
  }
  const declaredSize = Number(response.headers.get('content-length') ?? 0);
  if (declaredSize > MAX_IMAGE_BYTES) throw new Error('Image is too large');
  if (!response.body) throw new Error('Image response has no body');

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalSize = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalSize += value.byteLength;
    if (totalSize > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new Error('Image is too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

// Helper to add LLM errors to session for UI visibility
async function addSessionError(sessionId: string | undefined, userId: string, fileId: string, error: string) {
  if (!sessionId) return;

  try {
    const session = await db.select()
      .from(uploadSessions)
      .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, userId)))
      .get();

    if (session) {
      await db.update(uploadSessions)
        .set({
          meta: {
            uploadedFiles: session.meta?.uploadedFiles || [],
            processingQueue: session.meta?.processingQueue || [],
            errors: [
              ...(session.meta?.errors || []),
              { fileId, error }
            ]
          }
        })
        .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, userId)));
    }
  } catch (err) {
    console.error('[OCR Process] Failed to add session error:', err);
  }
}

interface OCRProcessResult {
  sourceId: string;
  success: boolean;
  ocrText?: string;
  confidence?: number;
  processingTime?: number;
  error?: string;
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const parsedBody = requestSchema.safeParse(await request.json());
    if (!parsedBody.success) {
      return NextResponse.json({ status: 'error', message: 'Invalid request', results: [] }, { status: 400 });
    }
    const { sourceIds, sessionId } = parsedBody.data;

    console.log(`[OCR Process] Received request for ${sourceIds?.length || 0} sources:`, sourceIds);

    if (!sourceIds || sourceIds.length === 0) {
      return NextResponse.json(
        {
          status: 'error',
          message: 'No source IDs provided',
          results: []
        },
        { status: 400 }
      );
    }

    const results: OCRProcessResult[] = [];

    // Fetch source records with file paths using compatible schema.
    // Scoped to the caller: another user's source must be indistinguishable
    // from one that does not exist.
    const sourceRecords = await Promise.all(
      sourceIds.map(async (id) => {
        try {
          return await db.select()
            .from(sourcesCurrentSchema)
            .where(and(
              eq(sourcesCurrentSchema.id, id),
              eq(sourcesCurrentSchema.userId, user.id)
            ))
            .get();
        } catch (error) {
          console.warn(`Failed to fetch source ${id}:`, error);
          return null;
        }
      })
    );

    // Any id the caller does not own (or that does not exist) fails the whole
    // request with a 404 — no per-id existence signal is returned.
    if (sourceRecords.some(record => !record)) {
      return NextResponse.json(
        {
          status: 'error',
          message: 'Source not found',
          results: []
        },
        { status: 404 }
      );
    }

    const sourcesToProcess = sourceRecords.filter((record) => !record?.meta?.llmProcessing?.processed);
    const alreadyProcessed = sourceRecords.filter((record) => record?.meta?.llmProcessing?.processed);
    for (const record of alreadyProcessed) {
      if (record) results.push({ sourceId: record.id, success: true });
    }

    console.log(`[OCR Process] Fetched ${sourceRecords.length} source records`);
    console.log(`[OCR Process] Source IDs to process:`, sourcesToProcess.map(r => r!.id));

    // Process OCR for each source
    let processedCount = 0;
    for (const sourceRecord of sourcesToProcess) {
      processedCount++;
      console.log(`[OCR Process] Processing source ${processedCount}/${sourcesToProcess.length}: ${sourceRecord?.id || 'null'}`);

      if (!sourceRecord) {
        results.push({
          sourceId: 'unknown',
          success: false,
          error: 'Source record not found'
        });
        continue;
      }

      try {
        console.log(`[OCR Process] Starting OCR for source ${sourceRecord.id}`);

        // Update status to processing using compatible schema
        await withErrorHandling(async () => {
          // Safely parse metadata
          let currentMeta = {};
          try {
            if (typeof sourceRecord.meta === 'string') {
              currentMeta = JSON.parse(sourceRecord.meta);
            } else {
              currentMeta = sourceRecord.meta || {};
            }
          } catch (parseError) {
            console.warn('Failed to parse source metadata:', parseError);
            currentMeta = {};
          }

          await db.update(sourcesCurrentSchema)
            .set({
              meta: {
                ...currentMeta,
                uploadInfo: {
                  ...(currentMeta as any).uploadInfo,
                  ocrStatus: 'processing'
                }
              },
              updatedAt: new Date().toISOString()
            })
            .where(eq(sourcesCurrentSchema.id, sourceRecord.id));
        }, 'updateOCRProcessingStatus');

        // Get file path/URL
        const fileUri = sourceRecord.uri;
        if (!fileUri) {
          throw new Error('No file path found in source record');
        }

        console.log(`[OCR Process] Reading Blob image for ${sourceRecord.id}`);

        let fileBuffer: Buffer;

        try {
          fileBuffer = await readBlobImage(fileUri);
          console.log(`[OCR Process] File read successfully, size: ${fileBuffer.length} bytes`);

          // Validate buffer
          const { OCRServiceServer } = await import('@/lib/ocr-service-server');
          const validation = OCRServiceServer.validateImageBuffer(fileBuffer);
          if (!validation.isValid) {
            throw new Error(validation.error || 'Invalid image buffer');
          }

          // Process with Gemini Vision or Tesseract OCR based on feature flag
          let ocrResult;
          const useGemini = process.env.GEMINI_VISION_ENABLED === 'true';

          if (useGemini) {
            try {
              const { getGeminiVisionService } = await import('@/lib/gemini-vision-service');
              ocrResult = await getGeminiVisionService().extractTextFromImage(fileBuffer, sourceRecord.id);
              console.log(`[Upload] Used Gemini vision for ${sourceRecord.id}`);
            } catch (geminiError) {
              console.error(`[Upload] Gemini failed for ${sourceRecord.id}:`, geminiError);

              if (process.env.GEMINI_FALLBACK_TO_TESSERACT === 'true') {
                console.log(`[Upload] Falling back to Tesseract for ${sourceRecord.id}`);
                ocrResult = await ocrServiceServer.processImageBuffer(fileBuffer, sourceRecord.id);
              } else {
                throw geminiError;
              }
            }
          } else {
            ocrResult = await ocrServiceServer.processImageBuffer(fileBuffer, sourceRecord.id);
          }

          console.log(`[OCR Process] OCR completed for ${sourceRecord.id}, extracted ${ocrResult.text.length} chars`);

          // Update source with OCR results using compatible schema
          await withErrorHandling(async () => {
            // Safely parse current metadata
            let currentMeta = {};
            try {
              if (typeof sourceRecord.meta === 'string') {
                currentMeta = JSON.parse(sourceRecord.meta);
              } else {
                currentMeta = sourceRecord.meta || {};
              }
            } catch (parseError) {
              console.warn('Failed to parse source metadata for update:', parseError);
              currentMeta = {};
            }

            await db.update(sourcesCurrentSchema)
              .set({
                ocrText: ocrResult.text,
                meta: {
                  ...currentMeta,
                  uploadInfo: {
                    ...(currentMeta as any).uploadInfo,
                    ocrStatus: 'completed',
                    ocrConfidence: ocrResult.confidence
                  }
                },
                updatedAt: new Date().toISOString()
              })
              .where(eq(sourcesCurrentSchema.id, sourceRecord.id));

            console.log(`[OCR Process] Database updated for ${sourceRecord.id}`);
          }, 'updateOCRResults');

          // Auto-trigger LLM processing if OCR text is substantial
          if (ocrResult.text && ocrResult.text.trim().length > 20) {
            console.log(`[OCR Process] Triggering LLM processing for ${sourceRecord.id}`);

            // Fetch fresh source data for LLM status updates (sourceRecord.meta is stale after OCR update)
            const getFreshSourceMeta = async () => {
              try {
                const freshSource = await db.select()
                  .from(sourcesCurrentSchema)
                  .where(eq(sourcesCurrentSchema.id, sourceRecord.id))
                  .get();
                if (!freshSource) return {};
                if (typeof freshSource.meta === 'string') {
                  return JSON.parse(freshSource.meta);
                }
                return freshSource.meta || {};
              } catch {
                return {};
              }
            };

            // Call LLM service directly (avoids auth redirect issues with HTTP fetch)
            try {
              await llmExtractionService.initialize();
              llmExtractionService.updateConfig({
                primaryProvider: (process.env.LLM_PROVIDER as 'openai' | 'anthropic') || 'openai',
                enableFallback: true,
                maxConcurrentExtractions: 1
              });

              const batchResult = await llmExtractionService.batchExtract([{
                id: sourceRecord.id,
                text: ocrResult.text,
                context: {
                  sourceType: 'screenshot',
                  language: sourceRecord.lang || 'en'
                }
              }], { userId: user.id, maxConcurrent: 1 });

              if (batchResult.success && batchResult.results.length > 0) {
                const dbResults = await batchCreatePlacesFromExtractions(batchResult.results, user.id);
                const placesCreated = dbResults.reduce((sum, r) => sum + (r.places?.length || 0), 0);

                // Update source with LLM success metadata (fetch fresh meta to preserve ocrStatus)
                const successMeta = await getFreshSourceMeta();
                await db.update(sourcesCurrentSchema)
                  .set({
                    meta: {
                      ...successMeta,
                      uploadInfo: { ...(successMeta as any).uploadInfo },
                      llmProcessing: {
                        processed: true,
                        model: process.env.LLM_PROVIDER || 'openai',
                        processedAt: new Date().toISOString(),
                        placesExtracted: placesCreated,
                        confidence: batchResult.results[0]?.metadata?.confidence_avg || 0
                      }
                    },
                    updatedAt: new Date().toISOString()
                  })
                  .where(eq(sourcesCurrentSchema.id, sourceRecord.id));

                console.log(`[OCR Process] LLM processing completed for ${sourceRecord.id}:`, {
                  placesExtracted: placesCreated,
                  successful: dbResults.filter(r => !r.error).length,
                  failed: dbResults.filter(r => r.error).length
                });
              } else {
                // Track LLM failure (no results returned)
                const errorMsg = 'No places found in text';
                const noResultsMeta = await getFreshSourceMeta();

                await db.update(sourcesCurrentSchema)
                  .set({
                    meta: {
                      ...noResultsMeta,
                      uploadInfo: { ...(noResultsMeta as any).uploadInfo },
                      llmProcessing: {
                        processed: false,
                        error: errorMsg,
                        processedAt: new Date().toISOString()
                      }
                    },
                    updatedAt: new Date().toISOString()
                  })
                  .where(eq(sourcesCurrentSchema.id, sourceRecord.id));

                await addSessionError(sessionId, user.id, sourceRecord.id, `LLM: ${errorMsg}`);
                console.warn(`[OCR Process] LLM extraction returned no results for ${sourceRecord.id}`);
              }
            } catch (err) {
              // Track LLM error with details
              const errorMsg = err instanceof Error ? err.message : 'Unknown LLM error';
              const errorMeta = await getFreshSourceMeta();

              await db.update(sourcesCurrentSchema)
                .set({
                  meta: {
                    ...errorMeta,
                    uploadInfo: { ...(errorMeta as any).uploadInfo },
                    llmProcessing: {
                      processed: false,
                      error: errorMsg,
                      processedAt: new Date().toISOString()
                    }
                  },
                  updatedAt: new Date().toISOString()
                })
                .where(eq(sourcesCurrentSchema.id, sourceRecord.id));

              await addSessionError(sessionId, user.id, sourceRecord.id, `LLM: ${errorMsg}`);
              console.error(`[OCR Process] LLM processing error for ${sourceRecord.id}:`, err);
            }
          } else {
            // Track skipped LLM (text too short)
            const skipReason = `Text too short (${ocrResult.text?.length || 0} chars)`;

            // Fetch fresh meta for skip status update (to preserve ocrStatus)
            const getSkipMeta = async () => {
              try {
                const freshSource = await db.select()
                  .from(sourcesCurrentSchema)
                  .where(eq(sourcesCurrentSchema.id, sourceRecord.id))
                  .get();
                if (!freshSource) return {};
                if (typeof freshSource.meta === 'string') {
                  return JSON.parse(freshSource.meta);
                }
                return freshSource.meta || {};
              } catch {
                return {};
              }
            };
            const skipMeta = await getSkipMeta();

            await db.update(sourcesCurrentSchema)
              .set({
                meta: {
                  ...skipMeta,
                  uploadInfo: { ...(skipMeta as any).uploadInfo },
                  llmProcessing: {
                    processed: false,
                    error: skipReason,
                    processedAt: new Date().toISOString()
                  }
                },
                updatedAt: new Date().toISOString()
              })
              .where(eq(sourcesCurrentSchema.id, sourceRecord.id));

            console.log(`[OCR Process] Skipping LLM - ${skipReason}`);
          }

          results.push({
            sourceId: sourceRecord.id,
            success: true,
            ocrText: ocrResult.text,
            confidence: ocrResult.confidence,
            processingTime: ocrResult.processingTime
          });

        } catch (fileError) {
          throw new Error(`Failed to read file: ${fileError}`);
        }

      } catch (error) {
        console.error(`[OCR Process] Failed for source ${sourceRecord.id}:`, error);

        // Update status to failed
        try {
          // Safely parse metadata for error update
          let currentMeta = {};
          try {
            if (typeof sourceRecord.meta === 'string') {
              currentMeta = JSON.parse(sourceRecord.meta);
            } else {
              currentMeta = sourceRecord.meta || {};
            }
          } catch (parseError) {
            console.warn('Failed to parse source metadata for error update:', parseError);
            currentMeta = {};
          }

          await db.update(sourcesCurrentSchema)
            .set({
              meta: {
                ...currentMeta,
                uploadInfo: {
                  ...(currentMeta as any).uploadInfo,
                  ocrStatus: 'failed',
                  ocrError: error instanceof Error ? error.message : 'OCR processing failed'
                }
              },
              updatedAt: new Date().toISOString()
            })
            .where(eq(sourcesCurrentSchema.id, sourceRecord.id));
        } catch (dbError) {
          console.error('[OCR Process] Failed to update error status in DB:', dbError);
        }

        results.push({
          sourceId: sourceRecord.id,
          success: false,
          error: error instanceof Error ? error.message : 'OCR processing failed'
        });
      }
    }

    // Update session if provided
    if (sessionId) {
      try {
        console.log(`[OCR Process] Updating session ${sessionId}`);
        const session = await db.select()
          .from(uploadSessions)
          .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)))
          .get();

        if (session) {
          const processedSources = results.filter(r => r.success).map(r => r.sourceId);
          const failedSources = results.filter(r => !r.success).map(r => r.sourceId);
          const currentQueue = session.meta?.processingQueue || [];
          const updatedQueue = currentQueue.filter(
            id => !processedSources.includes(id) && !failedSources.includes(id)
          );

          console.log(`[OCR Process] Session queue: ${currentQueue.length} -> ${updatedQueue.length}`);

          await db.update(uploadSessions)
            .set({
              meta: {
                uploadedFiles: session.meta?.uploadedFiles || [],
                processingQueue: updatedQueue,
                errors: session.meta?.errors || []
              }
            })
            .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.userId, user.id)));
        }
      } catch (sessionError) {
        console.error('[OCR Process] Failed to update session:', sessionError);
      }
    }

    const successCount = results.filter(r => r.success).length;
    const failedCount = results.filter(r => !r.success).length;

    console.log(`[OCR Process] Completed batch: ${successCount} successful, ${failedCount} failed`);

    return NextResponse.json({
      status: 'success',
      results,
      summary: {
        total: sourceIds.length,
        successful: successCount,
        failed: failedCount,
        averageConfidence: results
          .filter(r => r.success && r.confidence)
          .reduce((sum, r) => sum + (r.confidence || 0), 0) / successCount || 0
      },
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('OCR processing API error:', error);

    return NextResponse.json(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'OCR processing failed',
        results: [],
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}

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
