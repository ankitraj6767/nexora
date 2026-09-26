import type { ImageLike } from '@/lib/types';

/**
 * An account's avatar: the processed photo when there is one, otherwise the initial.
 *
 * `image` is the `ProfileView.avatar` rendering — signed rendition URLs, empty while the photo is still
 * processing, in which case the initial shows until it is ready rather than a broken frame.
 *
 * <h2>Accessibility</h2>
 * `aria-hidden` / empty alt throughout. The avatar sits beside the display name, which is always rendered as
 * text, so announcing it adds noise and no information.
 */
const SIZES = {
  sm: 'size-32 text-xs',
  md: 'size-40 text-sm',
  lg: 'size-64 text-xl',
  xl: 'size-96 text-4xl',
} as const;

/** The rendition to request for each size: roughly 2× the displayed pixels, for high-density screens. */
const VARIANT: Record<keyof typeof SIZES, string[]> = {
  sm: ['THUMB', 'SMALL'],
  md: ['THUMB', 'SMALL'],
  lg: ['THUMB', 'SMALL'],
  xl: ['SMALL', 'THUMB', 'MEDIUM'],
};

export type AvatarSize = keyof typeof SIZES;

/**
 * The initial to show.
 *
 * `Array.from` rather than `charAt(0)`, because a display name beginning with an emoji or any astral-plane
 * character would otherwise be sliced mid-surrogate and render as a replacement glyph.
 */
function initial(displayName: string): string {
  const first = Array.from(displayName.trim())[0];
  return first ? first.toUpperCase() : '?';
}

export function avatarUrl(
  image: ImageLike | null | undefined,
  size: AvatarSize,
): string | undefined {
  if (image?.status !== 'READY') {
    return undefined;
  }
  const renditions = image.renditions ?? [];
  for (const variant of VARIANT[size]) {
    const found = renditions.find((rendition) => rendition.variant === variant);
    if (found) {
      return found.url;
    }
  }
  return renditions[0]?.url;
}

export function Avatar({
  displayName,
  size = 'md',
  className = '',
  image,
}: {
  displayName: string;
  size?: AvatarSize;
  className?: string;
  image?: ImageLike | null;
}) {
  const url = avatarUrl(image, size);
  if (url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt=""
        aria-hidden="true"
        className={`shrink-0 rounded-full bg-accent-subtle object-cover ${SIZES[size]} ${className}`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full bg-accent-subtle font-semibold text-accent-text ${SIZES[size]} ${className}`}
    >
      {initial(displayName)}
    </span>
  );
}
