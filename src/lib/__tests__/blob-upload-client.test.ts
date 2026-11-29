/** @jest-environment node */

import { clearCachedUserBlobPrefix, prefixUserBlobPathname } from '@/lib/blob-upload-client';

const fetchMock = global.fetch as jest.Mock;
const prefix = `u/${'a'.repeat(64)}/`;

describe('client user Blob namespace', () => {
  beforeEach(() => {
    clearCachedUserBlobPrefix();
    fetchMock.mockReset();
  });

  afterEach(() => clearCachedUserBlobPrefix());

  it('prefixes paths with the authenticated server response and caches the prefix', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ prefix }) });

    await expect(prefixUserBlobPathname('screenshots/session/photo.jpg'))
      .resolves.toBe(`${prefix}screenshots/session/photo.jpg`);
    await expect(prefixUserBlobPathname('places/place/photo.jpg'))
      .resolves.toBe(`${prefix}places/place/photo.jpg`);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/blob/upload', { method: 'GET', cache: 'no-store' });
  });

  it('rejects absolute paths and already-prefixed paths before requesting a namespace', async () => {
    await expect(prefixUserBlobPathname('/outside.jpg')).rejects.toThrow('Invalid image upload path');
    await expect(prefixUserBlobPathname(`${prefix}already.jpg`)).rejects.toThrow('Invalid image upload path');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clears a failed namespace request so a later upload can retry', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ prefix }) });

    await expect(prefixUserBlobPathname('photo.jpg')).rejects.toThrow('Could not prepare image upload');
    await expect(prefixUserBlobPathname('photo.jpg')).resolves.toBe(`${prefix}photo.jpg`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a malformed server prefix', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ prefix: 'u/not-a-user-hash/' }) });
    await expect(prefixUserBlobPathname('photo.jpg')).rejects.toThrow('Could not prepare image upload');
  });
});
