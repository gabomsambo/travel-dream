import { z } from 'zod';

const MAX_URL_LENGTH = 2048;

/** Canonical HTTP(S) href, treating a bare host as https, or null for any other input. */
export function normalizeHttpUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Absolute HTTP(S) URL accepted for user-authored links. */
export const httpUrlSchema = z
  .string()
  .max(MAX_URL_LENGTH)
  .transform((value, ctx) => {
    const normalized = normalizeHttpUrl(value);
    if (normalized === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'URL must use http or https' });
      return z.NEVER;
    }
    return normalized;
  });

/**
 * A stored place website. A bare host is read as https and anything that is not
 * an http(s) URL becomes null, so an old value never rejects an unrelated save.
 * No length cap: an already-stored http(s) URL is echoed back by the editor and
 * must round-trip instead of being cleared.
 */
export const websiteUrlSchema = z.preprocess((value) => {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') return null;
  return normalizeHttpUrl(value);
}, z.string().nullable().optional());
