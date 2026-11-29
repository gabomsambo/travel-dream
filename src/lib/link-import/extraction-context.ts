import { isCountryName } from '@/lib/link-import/country-names';
import type { CanonicalSocialLink, LinkDetails } from '@/types/link-import';

const MAX_EXTRACTION_CONTEXT = 10_000;
const HASHTAG = /#[\p{L}\p{N}_]+/gu;

/** Whether a hashtag token names a country, so it is discovery metadata rather than a place. */
export function isCountryHashtag(tag: string): boolean {
  const name = tag.replace(/^#/, '').replace(/_/g, ' ').trim().toLowerCase();
  return name.length > 0 && isCountryName(name);
}

/** Drop country hashtags (#mexico) while keeping the rest of the caption. */
export function withoutCountryHashtags(value: string | undefined): string | undefined {
  return value
    ?.replace(HASHTAG, (tag) => (isCountryHashtag(tag) ? '' : tag))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Build the exact text fed to the social-link text extractor. */
export function extractionContext(
  link: CanonicalSocialLink,
  caption: string | undefined,
  details: LinkDetails | undefined,
): string {
  const pastedCaption = withoutCountryHashtags(caption);
  const postCaption = withoutCountryHashtags(details?.caption);
  const postTitle = withoutCountryHashtags(details?.title);
  const hashtags = (details?.hashtags ?? []).filter((tag) => !isCountryHashtag(`#${tag}`));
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
    postTitle ? `Post title: ${postTitle}` : '',
    hashtags.length ? `Hashtags: ${hashtags.map((tag) => `#${tag}`).join(' ')}` : '',
    postCaption && postCaption !== pastedCaption ? `Post caption:\n${postCaption}` : '',
    pastedCaption ? `Pasted caption:\n${pastedCaption}` : '',
  ].filter(Boolean);
  return lines.join('\n').slice(0, MAX_EXTRACTION_CONTEXT);
}
