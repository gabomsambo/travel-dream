import type { CanonicalSocialLink, LinkDetails } from '@/types/link-import';

const MAX_EXTRACTION_CONTEXT = 10_000;

/** Build the exact text fed to the social-link text extractor. */
export function extractionContext(
  link: CanonicalSocialLink,
  caption: string | undefined,
  details: LinkDetails | undefined,
): string {
  // Hashtags are discovery metadata, not named place evidence. Remove them
  // from both page and pasted captions so #mexico cannot resolve to Mexico City.
  const withoutHashtags = (value: string | undefined) => value?.replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim();
  const pastedCaption = withoutHashtags(caption);
  const postCaption = withoutHashtags(details?.caption);
  const lines = [
    `Social link: ${link.canonicalUrl}`,
    `Platform: ${link.platform}; content type: ${link.kind}`,
    link.placeName || details?.placeName ? `Place mentioned in link: ${link.placeName ?? details?.placeName}` : '',
    details?.placeAddress ? `Tagged place address: ${details.placeAddress}` : '',
    details?.placeCategory ? `Tagged place category: ${details.placeCategory}` : '',
    details?.placeCity ? `Tagged place city: ${details.placeCity}` : '',
    details?.placeSourceId ? `Tagged place source id: ${details.placeSourceId}` : '',
    link.handle ? `Creator handle: @${link.handle}` : '',
    details?.authorHandle && details.authorHandle !== link.handle ? `Creator handle: @${details.authorHandle}` : '',
    details?.author && details.author !== `@${link.handle}` ? `Creator: ${details.author}` : '',
    details?.title ? `Post title: ${details.title}` : '',
    postCaption && postCaption !== pastedCaption ? `Post caption:\n${postCaption}` : '',
    pastedCaption ? `Pasted caption:\n${pastedCaption}` : '',
  ].filter(Boolean);
  return lines.join('\n').slice(0, MAX_EXTRACTION_CONTEXT);
}
