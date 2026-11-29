import 'server-only';

export class BlobResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Blob response exceeds ${maxBytes} bytes`);
    this.name = 'BlobResponseTooLargeError';
  }
}

export function createBlobFetchSignal(timeoutMs: number, parentSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return parentSignal ? AbortSignal.any([parentSignal, timeoutSignal]) : timeoutSignal;
}

export function fetchBlobResponse(url: string, signal: AbortSignal): Promise<Response> {
  return fetch(url, { signal, redirect: 'error' });
}

/** Read a response incrementally and cancel as soon as the configured cap is crossed. */
export async function readResponseBufferWithinLimit(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError('maxBytes must be a positive safe integer');
  }

  const declaredSize = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new BlobResponseTooLargeError(maxBytes);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Blob response has no readable body');

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new BlobResponseTooLargeError(maxBytes);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes);
}
