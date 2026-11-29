import type { AttributionMeta } from '@/db/schema/attachments';
import { safeExternalUrl } from '@/lib/place-view/format';

interface PhotoAttributionProps {
  attribution: AttributionMeta | null | undefined;
  className?: string;
}

const baseClass = 'text-xs text-muted-foreground mt-1 line-clamp-1';

export function PhotoAttribution({ attribution, className }: PhotoAttributionProps) {
  if (!attribution) return null;

  const cls = className ? `${baseClass} ${className}` : baseClass;

  if (attribution.kind === 'google_places') {
    const authors = attribution.authorAttributions ?? [];
    if (authors.length === 0) {
      return <p className={cls}>Photo via Google</p>;
    }
    return (
      <p className={cls}>
        Photo by{' '}
        {authors.map((a, i) => (
          <span key={`${a.uri}-${i}`}>
            {i > 0 && ', '}
            {safeExternalUrl(a.uri) ? <a
              href={safeExternalUrl(a.uri)!}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:underline"
            >
              {a.displayName}
            </a> : a.displayName}
          </span>
        ))}{' '}
        on Google
      </p>
    );
  }

  if (attribution.kind === 'wikimedia') {
    const { authorText, licenseShortName, licenseUrl, descriptionUrl } = attribution;
    const authorLabel = authorText.trim() || 'Public Domain';
    const licenseHref = safeExternalUrl(licenseUrl);
    const descriptionHref = safeExternalUrl(descriptionUrl);
    const licenseNode = licenseHref ? (
      <a
        href={licenseHref}
        target="_blank"
        rel="noopener noreferrer"
        className="hover:underline"
      >
        {licenseShortName}
      </a>
    ) : (
      <span>{licenseShortName}</span>
    );
    return (
      <p className={cls}>
        {authorLabel}
        {licenseShortName && <> / {licenseNode}</>}
        {descriptionHref && (
          <>
            {' '}
            (
            <a
              href={descriptionHref}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:underline"
            >
              Wikimedia
            </a>
            )
          </>
        )}
      </p>
    );
  }

  if (attribution.kind === 'pexels') {
    const { photographer, photographerUrl, photoUrl } = attribution;
    const photographerHref = safeExternalUrl(photographerUrl);
    const photoHref = safeExternalUrl(photoUrl);
    return (
      <p className={cls}>
        Photo by{' '}
        {photographerHref ? <a
          href={photographerHref}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:underline"
        >
          {photographer}
        </a> : photographer}{' '}
        on{' '}
        {photoHref ? <a
          href={photoHref}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:underline"
        >
          Pexels
        </a> : 'Pexels'}
      </p>
    );
  }

  if (attribution.kind === 'tiktok') {
    const postUrl = safeExternalUrl(attribution.postUrl);
    return (
      <p className={cls}>
        From{' '}
        {postUrl ? <a href={postUrl} target="_blank" rel="noopener noreferrer" className="hover:underline">
          @{attribution.handle} on TikTok
        </a> : `@${attribution.handle} on TikTok`}
      </p>
    );
  }

  return null;
}
