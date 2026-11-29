import { z } from 'zod';

const MAX_URL_LENGTH = 2048;

const SCHEME_PREFIX = /^[a-z][a-z\d+.-]*:/i;

/**
 * Canonical HTTP(S) href. A schemeless dotted host is read as https, a dotted
 * "host:port" keeps its port, and anything else (javascript:, ftp:, placeholders
 * such as "N/A" or "none") becomes null.
 */
export function normalizeHttpUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;

  let candidate: string;
  if (SCHEME_PREFIX.test(raw)) {
    const beforeColon = raw.slice(0, raw.indexOf(':'));
    candidate = beforeColon.includes('.') ? `https://${raw}` : raw;
  } else {
    if (!raw.includes('.')) return null;
    candidate = `https://${raw}`;
  }

  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname.includes('.') ? url.href : null;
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
