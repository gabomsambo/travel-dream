/** @jest-environment node */

import {
  BlobResponseTooLargeError,
  createBlobFetchSignal,
  fetchBlobResponse,
  readResponseBufferWithinLimit,
} from '@/lib/blob-fetch';

describe('bounded Blob fetches', () => {
  it('uses redirect:error and the supplied timeout signal', async () => {
    const priorFetch = global.fetch;
    const response = new Response('image');
    global.fetch = jest.fn().mockResolvedValue(response) as unknown as typeof fetch;
    try {
      const signal = createBlobFetchSignal(2_000);
      await expect(fetchBlobResponse('https://blob.example/image.jpg', signal)).resolves.toBe(response);
      expect(global.fetch).toHaveBeenCalledWith('https://blob.example/image.jpg', {
        signal,
        redirect: 'error',
      });
    } finally {
      global.fetch = priorFetch;
    }
  });

  it('combines a parent cancellation with its own timeout', () => {
    const parent = new AbortController();
    const signal = createBlobFetchSignal(2_000, parent.signal);
    expect(signal.aborted).toBe(false);
    parent.abort();
    expect(signal.aborted).toBe(true);
  });

  it('streams a response into a bounded buffer', async () => {
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([1, 2]));
        controller.enqueue(Uint8Array.from([3]));
        controller.close();
      },
    }));

    await expect(readResponseBufferWithinLimit(response, 3)).resolves.toEqual(Buffer.from([1, 2, 3]));
  });

  it('rejects a declared size above the cap before reading the body', async () => {
    let cancelled = false;
    const response = new Response(new ReadableStream<Uint8Array>({
      cancel() { cancelled = true; },
    }), { headers: { 'content-length': '11' } });

    await expect(readResponseBufferWithinLimit(response, 10)).rejects.toBeInstanceOf(BlobResponseTooLargeError);
    expect(cancelled).toBe(true);
  });

  it('cancels a streamed response when the body crosses the cap', async () => {
    let cancelled = false;
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6));
        controller.enqueue(new Uint8Array(6));
      },
      cancel() { cancelled = true; },
    }));

    await expect(readResponseBufferWithinLimit(response, 10)).rejects.toBeInstanceOf(BlobResponseTooLargeError);
    expect(cancelled).toBe(true);
  });
});
