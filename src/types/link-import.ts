export type LinkPlatform = 'tiktok' | 'instagram';

export type LinkKind =
  | 'tiktok-video'
  | 'tiktok-photo'
  | 'tiktok-place'
  | 'tiktok-short'
  | 'instagram-post'
  | 'instagram-reel'
  | 'instagram-video'
  /** An Instagram `/share/…` link: its path holds a share token, not the post shortcode. */
  | 'instagram-share';

export interface CanonicalSocialLink {
  platform: LinkPlatform;
  kind: LinkKind;
  originalUrl: string;
  canonicalUrl: string;
  handle?: string;
  postId?: string;
  placeName?: string;
  placeId?: string;
  needsResolution: boolean;
}

export type LinkParseResult =
  | { supported: true; link: CanonicalSocialLink }
  | { supported: false; reason: string };

export interface LinkDetails {
  caption?: string;
  hashtags?: string[];
  author?: string;
  authorHandle?: string;
  placeName?: string;
  placeAddress?: string;
  placeCategory?: string;
  placeCity?: string;
  placeSourceId?: string;
  title?: string;
  /** Epoch milliseconds, the same unit as `TikTokImageRef.expiresAt`. */
  postedAt?: number;
  contentKind?: 'photo' | 'video';
}

export type LinkProviderReason =
  | 'disabled'
  | 'gone'
  | 'unavailable'
  | 'blocked'
  | 'format_changed'
  | 'transient'
  | 'throttled'
  /** The user's per-day page-read allowance is spent; distinct from the app-wide slot being busy. */
  | 'daily_limit'
  | 'safety_unavailable';

/** Signed TikTok CDN URLs are transient and must never enter persisted details. */
export interface TikTokImageRef {
  url: string;
  width?: number;
  height?: number;
  /** Epoch milliseconds, the same unit as `LinkDetails.postedAt`. */
  expiresAt?: number;
}

export interface LinkProviderResult {
  details?: LinkDetails;
  cachedResponse?: Record<string, string | number | boolean | null>;
  empty?: boolean;
  reason?: LinkProviderReason;
  /** In-memory only. `details` and provider history remain safe to persist. */
  transient?: { imageRefs?: TikTokImageRef[] };
}

export interface LinkProviderContext {
  userId?: string;
  forceRefresh?: boolean;
  /**
   * Wait for the app-wide request slot instead of reporting `throttled` when
   * another read holds it. Only for callers that can afford to wait: the
   * queue keeps deferring instead of blocking a worker.
   */
  waitForSlot?: boolean;
  /**
   * App-wide request slot already leased by the caller for this save. The
   * provider must use it instead of reserving another and must not release
   * it; the caller releases it when the save finishes.
   */
  heldSlot?: string;
}

export interface LinkProviderRecord {
  provider: string;
  status: 'ok' | 'empty' | 'error';
  details?: LinkDetails;
  cachedResponse?: Record<string, string | number | boolean | null>;
  reason?: LinkProviderReason;
  error?: string;
  fetchedAt: string;
}

export interface LinkResolution {
  status: 'not-needed' | 'resolved' | 'unresolved';
  error?: 'fetch-failed' | 'invalid-redirect' | 'hop-limit' | 'not-canonical' | 'disabled';
}

export interface LinkSourceMeta {
  originalUrl: string;
  canonicalUrl: string;
  aliasUrls?: string[];
  platform: LinkPlatform;
  kind: LinkKind;
  handle?: string;
  postId?: string;
  placeName?: string;
  placeId?: string;
  needsResolution: boolean;
  resolution: LinkResolution;
  captionText?: string;
  details?: LinkDetails;
  providers: LinkProviderRecord[];
  tiktokPhotoImport?: {
    status: 'importing' | 'imported' | 'failed';
    requestedAt?: string;
    sourceIds?: string[];
    count?: number;
  };
}
