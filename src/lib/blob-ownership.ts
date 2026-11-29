import 'server-only';

import { createHash } from 'node:crypto';
import { isAllowedBlobUrl } from '@/lib/blob-url';
import { isSafeBlobPathname } from '@/lib/image-upload';

export const MAX_BLOB_UPLOAD_BYTES = 10 * 1024 * 1024;

/** A stable, non-reversible namespace for one user's public uploads. */
export function userBlobPrefix(userId: string): string {
  const digest = createHash('sha256').update(userId).digest('hex');
  return `u/${digest}/`;
}

export function isUserBlobPathname(pathname: string, userId: string): boolean {
  return isSafeBlobPathname(pathname) && pathname.startsWith(userBlobPrefix(userId));
}

export function isUserBlobUrl(value: string, userId: string): boolean {
  if (!isAllowedBlobUrl(value)) return false;
  try {
    const pathname = new URL(value).pathname.slice(1);
    return isUserBlobPathname(pathname, userId);
  } catch {
    return false;
  }
}

/** The shape used by the orphan sweep, where the owner id is not stored in the key. */
export function isUserUploadPathname(pathname: string): boolean {
  return isSafeBlobPathname(pathname) && /^u\/[a-f0-9]{64}\/[^/]+/.test(pathname);
}
