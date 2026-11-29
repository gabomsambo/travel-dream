/**
 * Browser security headers for next.config.js `headers()`.
 *
 * The full content-security policy ships as Content-Security-Policy-Report-Only.
 * Mapbox GL needs blob workers plus its API hosts, client uploads PUT bytes to
 * https://vercel.com/api/blob and read from Vercel Blob, and BotID's challenge
 * script is loaded from this origin (the
 * withBotId proxy) with api.vercel.com as its upstream. Violations stay in the
 * browser console; there is no report collector to spam.
 *
 * Clickjacking is enforced immediately: X-Frame-Options DENY and a
 * one-directive Content-Security-Policy of frame-ancestors 'none'. Those two
 * skip BotID's challenge path. withBotId frames that path from this origin and
 * sets SAMEORIGIN / frame-ancestors 'self' on it; DENY on the same response
 * would block the sign-up challenge.
 */

/** First segment of the BotID proxy prefix in src/lib/middleware-paths.ts. */
const BOTID_EXCLUDED_SEGMENT = '149e9513-01fa-4fb0-aad4-566afd725d1b';

/** Matches every path, including `/`. `/:path*` does not match `/` under Next's strict matcher. */
const ALL_PATHS_SOURCE = '/(.*)';

/** Every path except the BotID challenge proxy. */
const FRAMING_PATHS_SOURCE = `/((?!${BOTID_EXCLUDED_SEGMENT}).*)`;

const REPORT_ONLY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "frame-src 'self'",
  "manifest-src 'self'",
  // Next.js emits inline bootstrap scripts. Mapbox GL's wasm path needs
  // wasm-unsafe-eval. va.vercel-scripts.com is the analytics script host
  // (production uses the same-origin /_vercel/insights script). BotID's
  // challenge script is same-origin via the withBotId rewrite.
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://va.vercel-scripts.com https://api.vercel.com",
  "style-src 'self' 'unsafe-inline'",
  [
    "img-src 'self' data: blob:",
    'https://*.public.blob.vercel-storage.com',
    'https://*.private.blob.vercel-storage.com',
    'https://images.pexels.com',
    'https://upload.wikimedia.org',
    'https://thumb.wikimedia.org',
    'https://*.googleusercontent.com',
    'https://places.googleapis.com',
    'https://api.mapbox.com',
    'https://*.tiles.mapbox.com',
  ].join(' '),
  "font-src 'self' data: https://api.mapbox.com",
  [
    "connect-src 'self'",
    'https://api.mapbox.com',
    'https://events.mapbox.com',
    'https://*.tiles.mapbox.com',
    'https://*.public.blob.vercel-storage.com',
    'https://*.private.blob.vercel-storage.com',
    'https://vercel.com',
    'https://api.vercel.com',
    'https://va.vercel-scripts.com',
    'https://vitals.vercel-insights.com',
  ].join(' '),
  // Mapbox GL's ESM bundle starts its worker from a blob: URL.
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
].join('; ');

const BASE_HEADERS = [
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains',
  },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
  { key: 'Content-Security-Policy-Report-Only', value: REPORT_ONLY_POLICY },
];

const FRAMING_HEADERS = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
];

function securityHeaderRules() {
  return [
    { source: ALL_PATHS_SOURCE, headers: BASE_HEADERS },
    { source: FRAMING_PATHS_SOURCE, headers: FRAMING_HEADERS },
  ];
}

module.exports = {
  BOTID_EXCLUDED_SEGMENT,
  ALL_PATHS_SOURCE,
  FRAMING_PATHS_SOURCE,
  REPORT_ONLY_POLICY,
  securityHeaderRules,
};
