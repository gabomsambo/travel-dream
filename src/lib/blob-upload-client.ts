'use client';

let prefixPromise: Promise<string> | null = null;

function fetchCurrentUserPrefix(): Promise<string> {
  if (!prefixPromise) {
    prefixPromise = fetch('/api/blob/upload', { method: 'GET', cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Could not prepare image upload');
        const body: unknown = await response.json();
        if (
          typeof body !== 'object' || body === null ||
          !('prefix' in body) || typeof body.prefix !== 'string' ||
          !/^u\/[a-f0-9]{64}\/$/.test(body.prefix)
        ) {
          throw new Error('Could not prepare image upload');
        }
        return body.prefix;
      })
      .catch((error: unknown) => {
        prefixPromise = null;
        throw error;
      });
  }
  return prefixPromise;
}

/** Prefix a relative client key with the current user's server-derived namespace. */
export async function prefixUserBlobPathname(pathname: string): Promise<string> {
  if (!pathname || pathname.startsWith('/') || pathname.startsWith('u/')) {
    throw new Error('Invalid image upload path');
  }
  return `${await fetchCurrentUserPrefix()}${pathname}`;
}

export function clearCachedUserBlobPrefix(): void {
  prefixPromise = null;
}
