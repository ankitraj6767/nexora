import type { MediaView, StoryKind } from '@/lib/types';

/**
 * A small still of one story frame: the smallest ready rendition of its photo (or a video's poster), or its
 * background colour for a text story. Decorative — the surrounding control carries the accessible name.
 *
 * Signed rendition URLs expire in minutes, which suits a surface re-read per visit.
 */
export function StoryThumb({
  kind,
  media,
  background,
  text,
  className = '',
}: {
  kind: StoryKind;
  media?: MediaView | null;
  background?: string | null;
  text?: string | null;
  className?: string;
}) {
  const renditions = media?.status === 'READY' ? (media.renditions ?? []) : [];
  const still =
    renditions.find((rendition) => rendition.variant === 'SMALL') ??
    renditions.find((rendition) => rendition.variant === 'POSTER') ??
    renditions.find((rendition) => rendition.variant === 'MEDIUM') ??
    renditions[0];
  const colour = background?.startsWith('#') ? background : undefined;

  return (
    <span
      aria-hidden="true"
      className={`relative flex items-center justify-center overflow-hidden bg-accent-subtle ${className}`}
      style={colour ? { backgroundColor: colour } : undefined}
    >
      {still && kind !== 'TEXT' ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={still.url} alt="" className="absolute inset-0 h-full w-full object-cover" />
      ) : text ? (
        <span className="line-clamp-3 px-4 text-center text-2xs font-semibold text-text-on-accent">
          {text}
        </span>
      ) : null}
      {kind === 'VIDEO' ? (
        <span className="absolute bottom-2 end-2 rounded-sm bg-overlay px-2 text-2xs text-text-on-accent">
          ▶
        </span>
      ) : null}
    </span>
  );
}
