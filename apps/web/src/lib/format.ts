/**
 * Formatting helpers.
 *
 * `Intl` throughout rather than hand-rolled arithmetic, because brief §56 requires the product to
 * work outside one locale from the start. A hand-written "2h ago" is English-only and pluralises
 * wrongly in most languages; `Intl.RelativeTimeFormat` is correct in all of them and is built in.
 */

/**
 * A compact relative timestamp: "now", "3m", "2h", "5d".
 *
 * Abbreviated because it sits inside a dense feed row where "3 minutes ago" would compete with the
 * author's name for width. `Intl` is still doing the work, so a non-English locale gets its own
 * abbreviations rather than English ones.
 *
 * Past two weeks it switches to an absolute date. "23d" is a number nobody converts; "14 Aug" is
 * immediately meaningful.
 */
export function relativeTime(iso: string, locale = 'en'): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) {
    return '';
  }

  const seconds = Math.round((Date.now() - then.getTime()) / 1000);

  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' });

  // Clock skew, or a post-dated item. Showing "in 3 seconds" for something that just happened is
  // worse than rounding to the reader's localized equivalent of "now".
  if (seconds < 45) {
    return format.format(0, 'second');
  }

  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return format.format(-minutes, 'minute');
  }

  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return format.format(-hours, 'hour');
  }

  const days = Math.round(hours / 24);
  if (days < 14) {
    return format.format(-days, 'day');
  }

  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    // Year only when it is not the current one — "14 Aug 2026" is noise in the year 2026.
    ...(then.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  }).format(then);
}

/** The full timestamp, for a `title` attribute and for screen readers. */
export function absoluteTime(iso: string, locale = 'en'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(date);
}

/**
 * Counts, abbreviated: 1200 becomes "1.2K".
 *
 * `Intl.NumberFormat` with `notation: 'compact'` rather than dividing by 1000, because the
 * thresholds and suffixes differ by locale — Indian English groups by lakh and crore, and a
 * hand-rolled version silently gets that wrong for a large share of this product's expected users.
 */
export function compactCount(value: number, locale = 'en'): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(
    value,
  );
}

/**
 * The audience label shown on a post.
 *
 * Plain words, not the enum. `CLOSE_FRIENDS` is a database value; "Close friends" is what a person
 * reads. An unrecognised value falls through to a neutral label rather than rendering raw
 * `SCREAMING_SNAKE_CASE` at the user.
 */
export function audienceLabel(audience: string): string {
  switch (audience) {
    case 'PUBLIC':
      return 'Public';
    case 'FOLLOWERS':
      return 'Followers';
    case 'FRIENDS':
      return 'Friends';
    case 'CLOSE_FRIENDS':
      return 'Close friends';
    case 'PRIVATE':
      return 'Only you';
    case 'CUSTOM':
      return 'Custom';
    default:
      return 'Limited';
  }
}

/**
 * `audienceLabel`, in the reader's language. Same fallback rule: an unrecognised value is "Limited", never
 * the raw enum.
 */
export function audienceText(
  t: (
    key: `post.audience.${'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'CLOSE_FRIENDS' | 'PRIVATE' | 'CUSTOM' | 'LIMITED'}`,
  ) => string,
  audience: string,
): string {
  switch (audience) {
    case 'PUBLIC':
    case 'FOLLOWERS':
    case 'FRIENDS':
    case 'CLOSE_FRIENDS':
    case 'PRIVATE':
    case 'CUSTOM':
      return t(`post.audience.${audience}`);
    default:
      return t('post.audience.LIMITED');
  }
}
