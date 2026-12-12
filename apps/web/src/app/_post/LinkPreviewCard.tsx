'use client';

import { useEffect, useRef, useState } from 'react';
import type { LinkPreview } from '@/lib/types';
import { useT } from '@/i18n/client';
import { useDataSaver } from '../_data-saver/DataSaverProvider';

/**
 * The card under a post for the link in its body — `PostView.linkPreview`.
 *
 * <h2>Third-party content, handled as such</h2>
 *   - Every text field is plain text from the linked site. It is rendered as React text, never as markup.
 *   - Only an `https:` link becomes a card, and only an `https:` image is loaded. The server already enforces the
 *     image rule; checking again here keeps the card honest if that ever changes.
 *   - The image is loaded straight from the site (the server does not proxy it), so it goes with
 *     `referrerPolicy="no-referrer"` — the site learns nothing about which post it was shown on — and lazily,
 *     so a feed does not fetch from every linked host on first paint. It is a plain `<img>`: `next.config.ts`
 *     allows no remote image hosts, and these are arbitrary ones. If it fails, it is dropped rather than left
 *     as a broken frame.
 *   - Under data saver the image is not loaded at all: it is a third-party download of unknown size, and the
 *     card reads fine as text.
 *   - The link opens in a new tab with `noopener noreferrer` (no window handle, no referer) and
 *     `nofollow ugc` (author-supplied, passes no ranking).
 *
 * <h2>Accessibility</h2>
 * One link, whose name is the site, the title and the description in reading order, plus a visually hidden
 * "opens in a new tab". The image is decorative (`alt=""`): the title beside it already says what it shows.
 */
function httpsUrl(value: string | undefined): URL | null {
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function LinkPreviewCard({ preview }: { preview: LinkPreview }) {
  const t = useT();
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const saving = useDataSaver();
  const imageRef = useRef<HTMLImageElement>(null);
  const link = httpsUrl(preview.url);
  const imageHref = link && !saving ? httpsUrl(preview.imageUrl)?.href : undefined;
  const image = imageHref === failedImage ? undefined : imageHref;

  // Handle failures before hydration as well as errors from newly eligible images. A late event
  // from a previously detached element must not affect the current resource.
  useEffect(() => {
    const element = imageRef.current;
    if (!image || !element) return;
    const fail = () => {
      if (imageRef.current === element) setFailedImage(image);
    };
    if (element.complete && element.naturalWidth === 0) {
      fail();
    }
    element.addEventListener('error', fail);
    return () => element.removeEventListener('error', fail);
  }, [image]);

  if (!link) {
    return null;
  }
  const host = link.hostname.replace(/^www\./, '');
  const siteName = preview.siteName?.trim();
  const site = siteName?.length ? siteName : host;
  const title = preview.title?.trim();
  const description = preview.description?.trim();

  return (
    <a
      href={link.href}
      target="_blank"
      rel="noopener noreferrer nofollow ugc"
      className="nx-focusable mt-12 flex overflow-hidden rounded-md border border-border bg-surface hover:bg-surface-hover"
    >
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- arbitrary third-party hosts; see above.
        <img
          key={image}
          src={image}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          ref={imageRef}
          className="w-96 shrink-0 bg-surface-sunken object-cover"
        />
      ) : null}
      <span className="min-w-0 flex-1 p-12">
        <span className="block truncate text-xs text-text-muted">{site}</span>
        {title ? (
          <span className="mt-2 line-clamp-2 block text-sm font-semibold text-text">{title}</span>
        ) : null}
        {description ? (
          <span className="mt-2 line-clamp-2 block text-xs text-text-muted">{description}</span>
        ) : null}
        {/* The destination, when the site name does not already say it. */}
        {site !== host ? (
          <span className="mt-4 block truncate text-2xs text-text-subtle">{host}</span>
        ) : null}
        <span className="sr-only"> {t('post.linkOpensNewTab')}</span>
      </span>
    </a>
  );
}
