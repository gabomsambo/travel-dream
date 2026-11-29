import { z } from 'zod';

const MAX_URL_LENGTH = 2048;
const MAX_WEBSITE_LENGTH = 8192;

const SCHEME_PREFIX = /^[a-z][a-z\d+.-]*:/i;

function explicitScheme(raw: string): string | null {
  if (!SCHEME_PREFIX.test(raw)) return null;
  const prefix = raw.slice(0, raw.indexOf(':')).toLowerCase();
  return prefix.includes('.') ? null : prefix;
}

/**
 * Canonical HTTP(S) href. A schemeless dotted host is read as https, a dotted
 * "host:port" keeps its port, and anything else (javascript:, ftp:, placeholders
 * such as "N/A" or "none") becomes null.
 */
export function normalizeHttpUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;

  const scheme = explicitScheme(raw);
  let candidate: string;
  if (scheme !== null) {
    if (scheme !== 'http' && scheme !== 'https') return null;
    candidate = raw;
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

function hasNonHttpScheme(value: string): boolean {
  const scheme = explicitScheme(value.trim());
  return scheme !== null && scheme !== 'http' && scheme !== 'https';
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
    if (normalized.length > MAX_URL_LENGTH) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `URL must be at most ${MAX_URL_LENGTH} characters` });
      return z.NEVER;
    }
    return normalized;
  });

/**
 * A stored place website. A bare host is read as https, anything that is not an
 * http(s) URL becomes null, and an explicit non-http scheme is left null so an
 * old value never rejects an unrelated save. Over-long input still fails.
 */
export const websiteUrlSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value !== 'string') return null;
    return value;
  },
  z
    .string()
    .max(MAX_WEBSITE_LENGTH)
    .nullable()
    .optional()
    .transform((value, ctx) => {
      if (typeof value !== 'string') return value;
      const normalized = normalizeHttpUrl(value);
      if (normalized !== null && normalized.length > MAX_WEBSITE_LENGTH) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Website must be at most ${MAX_WEBSITE_LENGTH} characters` });
        return z.NEVER;
      }
      return normalized;
    }),
);

/**
 * A website cell from a spreadsheet import. Bare hosts become https and
 * placeholders such as "N/A" become null without dropping the row, while an
 * explicit non-http scheme still fails the cell.
 */
export const importWebsiteUrlSchema = z
  .string()
  .max(MAX_WEBSITE_LENGTH)
  .transform((value, ctx) => {
    const normalized = normalizeHttpUrl(value);
    if (normalized !== null) {
      if (normalized.length > MAX_WEBSITE_LENGTH) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Website must be at most ${MAX_WEBSITE_LENGTH} characters` });
        return z.NEVER;
      }
      return normalized;
    }
    if (hasNonHttpScheme(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'URL must use http or https' });
      return z.NEVER;
    }
    return null;
  });
