import type { MediaRendition, MediaView } from '@/lib/types';
import { VideoPlayer } from './VideoPlayer';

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

function srcSet(renditions: MediaRendition[]): string {
  return renditions
    .filter((rendition) => rendition.variant !== 'ORIGINAL' && rendition.width > 0)
    .map((rendition) => `${rendition.url} ${rendition.width}w`)
    .join(', ');
}

function best(renditions: MediaRendition[]): MediaRendition | undefined {
  return (
    renditions.find((rendition) => rendition.variant === 'MEDIUM') ??
    renditions.find((rendition) => rendition.variant === 'SMALL') ??
    renditions[renditions.length - 1]
  );
}

function Tile({ media, single, sizes }: { media: MediaView; single: boolean; sizes: string }) {
  const renditions = media.renditions ?? [];
  const chosen = best(renditions);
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
          srcSet={srcSet(renditions) || undefined}
          sizes={sizes}
          alt={media.altText ?? ''}
          loading="lazy"
          decoding="async"
          width={chosen.width}
          height={chosen.height}
          className="h-full w-full object-cover"
        />
        {media.altText ? (
          <span className="absolute bottom-4 left-4 rounded-sm bg-surface/90 px-4 text-2xs font-semibold text-text">
            ALT
          </span>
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
      aria-label={failed ? 'Photo unavailable' : 'Photo still processing'}
    >
      <span className="rounded-sm bg-surface/90 px-8 py-2 text-xs text-text-muted">
        {failed ? 'This photo couldn’t be shown' : 'Processing photo…'}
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

  if (media.length === 1 && media[0]) {
    return (
      <div className="mt-12">
        <Tile media={media[0]} single={true} sizes="(min-width: 1024px) 600px, 100vw" />
      </div>
    );
  }
  const shown = all ? media : media.slice(0, 4);
  const extra = media.length - shown.length;
  return (
    <ul aria-label={`${media.length} photos`} className="mt-12 grid grid-cols-2 gap-4">
      {shown.map((item, index) => (
        <li key={item.id} className="relative">
          <Tile media={item} single={false} sizes="(min-width: 1024px) 300px, 50vw" />
          {index === shown.length - 1 && extra > 0 ? (
            <span className="absolute inset-0 flex items-center justify-center rounded-md bg-surface/70 text-lg font-semibold text-text">
              +{extra}
              <span className="sr-only"> more photos, open the post to see them</span>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
