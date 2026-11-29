import { NextResponse } from 'next/server';

/**
 * The app's public auth routes accept JSON bodies only. The middleware limiter
 * reads the submitted email with this same test, so a body the route acts on is
 * always one the per-email bucket counted.
 */
export function isJsonContentType(contentType: string | null): boolean {
  return contentType?.includes('application/json') ?? false;
}

type JsonBodyResult = { ok: true; body: unknown } | { ok: false; response: NextResponse };

export async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Send the request as JSON.' }, { status: 415 }),
    };
  }
  try {
    return { ok: true, body: await request.json() };
  } catch {
    return { ok: false, response: NextResponse.json({ error: 'Invalid request' }, { status: 400 }) };
  }
}
