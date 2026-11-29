import { z } from 'zod';

/** Absolute HTTP(S) URL accepted for user-authored links. */
export const httpUrlSchema = z.string().max(2048).url().refine((value) => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}, 'URL must use http or https');
