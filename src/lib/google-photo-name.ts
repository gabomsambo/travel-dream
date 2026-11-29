export const GOOGLE_PHOTO_NAME_RE = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;

export function isGooglePhotoName(value: string): boolean {
  return GOOGLE_PHOTO_NAME_RE.test(value);
}
