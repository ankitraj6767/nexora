/**
 * An account's avatar.
 *
 * <h2>Why this renders an initial rather than an image</h2>
 * `ProfileView` carries `avatarMediaId` and `avatarBlurhash`, so the data model is ready — but there
 * is no endpoint that turns a media id into a rendition URL for an *avatar*. `media` serves signed
 * rendition URLs for post attachments, and nothing writes an avatar asset today: the profile PATCH
 * accepts bio, pronouns, location, website, workplace and education, and no avatar field at all.
 *
 * So an `<img>` here would point at nothing on every row in the product. Brief §69 rules that out,
 * and a broken-image icon is a worse first impression than a well-set initial. When avatar upload
 * lands, this is the single component that changes.
 *
 * <h2>Accessibility</h2>
 * `aria-hidden` throughout. The initial is derived from a display name that is always rendered as
 * text beside it, so announcing "A" before "Ankit Raj" adds noise and no information. A decorative
 * duplicate of adjacent text is exactly what `aria-hidden` is for.
 */

const SIZES = {
  sm: 'size-32 text-xs',
  md: 'size-40 text-sm',
  lg: 'size-64 text-xl',
  xl: 'size-96 text-4xl',
} as const;

export type AvatarSize = keyof typeof SIZES;

/**
 * The initial to show.
 *
 * `Array.from` rather than `charAt(0)`, because a display name beginning with an emoji or any
 * astral-plane character would otherwise be sliced mid-surrogate and render as a replacement glyph.
 * Given that people do start their display names with emoji, this is the common case rather than an
 * edge case.
 */
function initial(displayName: string): string {
  const first = Array.from(displayName.trim())[0];
  return first ? first.toUpperCase() : '?';
}

export function Avatar({
  displayName,
  size = 'md',
  className = '',
}: {
  displayName: string;
  size?: AvatarSize;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full bg-accent-subtle font-semibold text-accent-text ${SIZES[size]} ${className}`}
    >
      {initial(displayName)}
    </span>
  );
}
