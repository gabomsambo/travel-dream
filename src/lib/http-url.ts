import { z } from 'zod';

const MAX_URL_LENGTH = 2048;

/** Absolute HTTP(S) URL accepted for user-authored links. */
export const httpUrlSchema = z.string().max(MAX_URL_LENGTH).url().refine((value) => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}, 'URL must use http or https');

/**
 * A stored place website. A bare host is read as https and anything that is not
 * an http(s) URL becomes null, so an old value never rejects an unrelated save.
 */
export const websiteUrlSchema = z.preprocess((value) => {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href.length <= MAX_URL_LENGTH ? url.href : null;
  } catch {
    return null;
  }
}, z.string().max(MAX_URL_LENGTH).nullable().optional());
