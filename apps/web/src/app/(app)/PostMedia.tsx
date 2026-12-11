'use client';

import { useState } from 'react';
import type { MediaRendition, MediaView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { Lightbox, type LightboxImage } from '../_ui/Lightbox';
import { VideoPlayer } from './VideoPlayer';
import { useDataSaver } from '../_data-saver/DataSaverProvider';

/**
 * A post's photos.
 *
 * Plain `<img>` with `srcset` from the server's rendition ladder, not `next/image`: the URLs are short-lived
 * signed GETs, and Next's optimiser would fetch and cache them server-side under a key that outlives the
 * signature — a second copy of somebody's photo, held somewhere the privacy gate does not reach.
 *
 * States are distinct: a photo still processing shows its placeholder and says so; one that failed or was
 * removed says that, rather than rendering a broken image or silently vanishing from a gallery whose count
 * the author can see.
 *
 * A ready photo is a button that opens the full-screen viewer (`_ui/Lightbox`) at that photo, with every
 * ready photo in the post — including the ones a feed card folds into "+N" — so the viewer's arrows cover
 * the whole gallery.
 */

/**
 * `g4x3:` + base64 of a 4×3 RGB thumbnail (`ImageProcessor`) → a diagonal CSS gradient through the top-left,
 * centre and bottom-right pixels. Any other prefix means "a plain box", as the server's comment asks.
 */
function placeholder(blurhash: string | undefined): string | undefined {
  if (!blurhash?.startsWith('g4x3:')) {
    return undefined;
  }
  let bytes: string;
  try {
    bytes = atob(blurhash.slice(5));
  } catch {
    return undefined;
  }
  if (bytes.length < 36) {
    return undefined;
  }
  const pixel = (index: number) =>
    `rgb(${bytes.charCodeAt(index * 3)}, ${bytes.charCodeAt(index * 3 + 1)}, ${bytes.charCodeAt(index * 3 + 2)})`;
  return `linear-gradient(135deg, ${pixel(0)}, ${pixel(5)}, ${pixel(11)})`;
}

/** Under data saver only the two smallest sizes are offered, so a high-density screen cannot pick MEDIUM. */
const DATA_SAVER_VARIANTS = new Set(['THUMB', 'SMALL']);

function srcSet(renditions: MediaRendition[], saving = false): string {
  return renditions
    .filter((rendition) => rendition.variant !== 'ORIGINAL' && rendition.width > 0)
    .filter((rendition) => !saving || DATA_SAVER_VARIANTS.has(rendition.variant))
    .map((rendition) => `${rendition.url} ${rendition.width}w`)
    .join(', ');
}

function best(renditions: MediaRendition[], saving = false): MediaRendition | undefined {
  if (saving) {
    // SMALL (480 px) is the data-saver size; THUMB is always produced, so it is the fallback before MEDIUM.
    return (
      renditions.find((rendition) => rendition.variant === 'SMALL') ??
      renditions.find((rendition) => rendition.variant === 'THUMB') ??
      renditions.find((rendition) => rendition.variant === 'MEDIUM') ??
      renditions[0]
    );
  }
  return (
    renditions.find((rendition) => rendition.variant === 'MEDIUM') ??
    renditions.find((rendition) => rendition.variant === 'SMALL') ??
    renditions[renditions.length - 1]
  );
}

/** The largest non-original rendition, for the viewer. */
function largest(renditions: MediaRendition[]): MediaRendition | undefined {
  return (
    renditions.find((rendition) => rendition.variant === 'LARGE') ??
    renditions.find((rendition) => rendition.variant === 'MEDIUM') ??
    renditions[renditions.length - 1]
  );
}

export function lightboxImages(media: MediaView[]): { images: LightboxImage[]; ids: string[] } {
  const images: LightboxImage[] = [];
  const ids: string[] = [];
  for (const item of media) {
    const chosen =
      item.status === 'READY' && item.kind !== 'VIDEO' ? largest(item.renditions ?? []) : undefined;
    if (chosen) {
      images.push({
        src: chosen.url,
        srcSet: srcSet(item.renditions ?? []) || undefined,
        alt: item.altText ?? '',
        width: chosen.width,
        height: chosen.height,
      });
      ids.push(item.id);
    }
  }
  return { images, ids };
}

function Tile({
  media,
  single,
  sizes,
  onOpen,
  openLabel,
}: {
  media: MediaView;
  single: boolean;
  sizes: string;
  onOpen?: () => void;
  openLabel?: string;
}) {
  const t = useT();
  const saving = useDataSaver();
  const renditions = media.renditions ?? [];
  const chosen = best(renditions, saving);
  const ratio =
    single && media.width && media.height
      ? Math.min(Math.max(media.width / media.height, 0.8), 1.91)
      : 1;
  const background = placeholder(media.blurhash);

  const frame = 'relative w-full overflow-hidden rounded-md bg-surface-sunken';
  const style = {
    aspectRatio: String(ratio),
    ...(background ? { backgroundImage: background } : {}),
  };

  if (media.status === 'READY' && chosen) {
    return (
      <div className={frame} style={style}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={chosen.url}
          srcSet={srcSet(renditions, saving) || undefined}
          sizes={sizes}
          alt={media.altText ?? ''}
          loading="lazy"
          decoding="async"
          width={chosen.width}
          height={chosen.height}
          className="h-full w-full object-cover"
        />
        {media.altText ? (
          <span className="absolute bottom-4 start-4 rounded-sm bg-surface/90 px-4 text-2xs font-semibold text-text">
            ALT
          </span>
        ) : null}
        {/*
          The opener is a transparent button laid over the photo rather than a button wrapped around it: a
          button's children are presentational, so wrapping would hide the image — and its description — from
          assistive technology. This way the photo keeps its alt text and the button has its own name.
        */}
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            aria-label={openLabel}
            className="nx-focusable absolute inset-0 cursor-zoom-in rounded-md"
          />
        ) : null}
      </div>
    );
  }

  const failed = media.status === 'FAILED' || media.status === 'REJECTED';
  return (
    <div
      className={`${frame} flex items-center justify-center`}
      style={style}
      role="img"
      aria-label={failed ? t('attachments.photoUnavailable') : t('attachments.photoProcessing')}
    >
      <span className="rounded-sm bg-surface/90 px-8 py-2 text-xs text-text-muted">
        {failed ? t('attachments.photoFailed') : t('attachments.processingPhoto')}
      </span>
    </div>
  );
}

export function PostMedia({
  media,
  all = false,
}: {
  media: MediaView[] | undefined;
  /** The post page shows every photo; a feed card shows four and a count. */
  all?: boolean;
}) {
  const t = useT();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const gallery = lightboxImages(media ?? []);
  const selectedIndex = selectedId === null ? -1 : gallery.ids.indexOf(selectedId);
  // A fresh read can reorder the READY album. Use only its currently eligible source for the
  // selected photo, and close rather than swapping or reopening when that photo disappears.
  if (selectedId !== null && selectedIndex === -1) setSelectedId(null);
  if (!media || media.length === 0) {
    return null;
  }
  if (media.length === 1 && media[0]?.kind === 'VIDEO') {
    return (
      <div className="mt-12">
        <VideoPlayer media={media[0]} className="w-full" />
      </div>
    );
  }

  const opener = (item: MediaView) => {
    const position = gallery.ids.indexOf(item.id);
    return position === -1
      ? {}
      : {
          onOpen: () => setSelectedId(item.id),
          openLabel: t('post.openImage', { n: position + 1, total: gallery.ids.length }),
        };
  };
  const viewer = (
    <Lightbox
      images={gallery.images}
      index={selectedIndex === -1 ? null : selectedIndex}
      onIndex={(index) => setSelectedId(gallery.ids[index] ?? null)}
      onClose={() => setSelectedId(null)}
    />
  );

  if (media.length === 1 && media[0]) {
    return (
      <div className="mt-12">
        <Tile
          media={media[0]}
          single={true}
          sizes="(min-width: 1024px) 600px, 100vw"
          {...opener(media[0])}
        />
        {viewer}
      </div>
    );
  }
  const shown = all ? media : media.slice(0, 4);
  const extra = media.length - shown.length;
  const lastShown = shown.at(-1);
  // If the covered tile has no opener, +N can still open the first already-eligible hidden image.
  const hiddenReady =
    extra > 0 && lastShown && !gallery.ids.includes(lastShown.id)
      ? media.slice(shown.length).find((item) => gallery.ids.includes(item.id))
      : undefined;
  const extraOpener = hiddenReady ? opener(hiddenReady) : undefined;
  const extraClass =
    'absolute inset-0 flex items-center justify-center bg-surface/70 text-lg font-semibold text-text';

  return (
    <>
      <ul
        aria-label={t('attachments.gallery', { count: media.length })}
        className="mt-12 grid grid-cols-2 gap-4"
      >
        {shown.map((item, index) => (
          <li key={item.id} className="relative">
            <Tile
              media={item}
              single={false}
              sizes="(min-width: 1024px) 300px, 50vw"
              {...opener(item)}
            />
            {index === shown.length - 1 && extra > 0 ? (
              extraOpener?.onOpen ? (
                <button
                  type="button"
                  onClick={extraOpener.onOpen}
                  aria-label={extraOpener.openLabel}
                  className={`${extraClass} nx-focusable cursor-zoom-in rounded-md`}
                >
                  +{extra}
                </button>
              ) : (
                // If the covered photo is ready, its existing button still receives the tap.
                <span className={`${extraClass} pointer-events-none`}>
                  +{extra}
                  <span className="sr-only"> {t('attachments.morePhotos')}</span>
                </span>
              )
            ) : null}
          </li>
        ))}
      </ul>
      {viewer}
    </>
  );
}
