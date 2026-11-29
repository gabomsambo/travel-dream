/** @jest-environment node */
jest.mock('server-only', () => ({}));

import { createHash } from 'node:crypto';
import { isUserBlobPathname, isUserBlobUrl, userBlobPrefix } from '@/lib/blob-ownership';

describe('user Blob namespaces', () => {
  const userId = 'user-a';
  const prefix = `u/${createHash('sha256').update(userId).digest('hex')}/`;

  it('uses the full lowercase SHA-256 digest as the namespace', () => {
    expect(userBlobPrefix(userId)).toBe(prefix);
    expect(userBlobPrefix(userId)).toMatch(/^u\/[a-f0-9]{64}\/$/);
  });

  it('accepts only safe paths under the current user prefix', () => {
    expect(isUserBlobPathname(`${prefix}screenshots/session/file.jpg`, userId)).toBe(true);
    expect(isUserBlobPathname('screenshots/session/file.jpg', userId)).toBe(false);
    expect(isUserBlobPathname(`${userBlobPrefix('user-b')}image.jpg`, userId)).toBe(false);
    expect(isUserBlobPathname(`${prefix}../other.jpg`, userId)).toBe(false);
    expect(isUserBlobPathname(`${prefix}nested%2f..%2fother.jpg`, userId)).toBe(false);
  });

  it('requires an allowed public store and the same user prefix in the URL', () => {
    expect(isUserBlobUrl(
      `https://teststore.public.blob.vercel-storage.com/${prefix}places/image.jpg`,
      userId,
    )).toBe(true);
    expect(isUserBlobUrl(
      `https://teststore.public.blob.vercel-storage.com/${userBlobPrefix('user-b')}image.jpg`,
      userId,
    )).toBe(false);
    expect(isUserBlobUrl('https://example.com/u/image.jpg', userId)).toBe(false);
    expect(isUserBlobUrl(
      `https://teststore.private.blob.vercel-storage.com/${prefix}image.jpg`,
      userId,
    )).toBe(false);
  });
});
