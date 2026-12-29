/**
 * Presentation helpers, kept in one place so every screen renders a count or a date the same way.
 *
 * All of these are pure and locale-aware through `Intl`. None of them throw on bad input — a screen
 * that received a malformed timestamp from the API should degrade to something readable, not crash a
 * render — so each falls back rather than propagating.
 */

/**
 * A compact count: 1234 becomes "1.2K", 1_500_000 becomes "1.5M".
 *
 * Uses `Intl.NumberFormat` with `notation: 'compact'`, so it localises the suffix and the grouping
 * rather than hardcoding K/M/B. Negative numbers are clamped to 0, because every count this renders is
 * a follower or engagement total and a negative one is a bug upstream, not something to display.
 */
export function compactCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const clamped = Math.max(0, Math.trunc(value));
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(
    clamped,
  );
}

/** A plain grouped integer: 1234 becomes "1,234". For places a precise number matters. */
export function exactCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  return new Intl.NumberFormat().format(Math.trunc(value));
}

/**
 * A short absolute date, e.g. "31 Aug 2026". For "joined" lines and chart axes where a relative time
 * would be noise.
 */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** Format a server-reported UTC calendar day without shifting it into the host's time zone. */
export function shortUtcDate(day: string | null | undefined): string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const date = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return '';
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/**
 * An absolute date and time, e.g. "31 Aug 2026, 14:05". For "as of" lines, where the minute matters and a
 * relative time would drift while the page stays open.
 */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    date,
  );
}

/**
 * A relative time: "just now", "3h ago", "2d ago".
 *
 * Falls back to {@link shortDate} beyond a week, because "37d ago" is harder to read than a date.
 * Uses `Intl.RelativeTimeFormat` for the localised unit strings.
 */
export function relativeTime(iso: string | null | undefined): string {
  if (!iso) {
    return '';
  }
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) {
    return '';
  }

  const seconds = Math.round((then - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'narrow' });

  if (abs < 45) {
    return 'just now';
  }
  if (abs < 3600) {
    return rtf.format(Math.round(seconds / 60), 'minute');
  }
  if (abs < 86_400) {
    return rtf.format(Math.round(seconds / 3600), 'hour');
  }
  if (abs < 604_800) {
    return rtf.format(Math.round(seconds / 86_400), 'day');
  }
  return shortDate(iso);
}

/** A percentage with one decimal, from a 0..1 fraction. Clamps and tolerates junk. */
export function percent(fraction: number | null | undefined): string {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) {
    return '—';
  }
  return `${(Math.max(0, Math.min(1, fraction)) * 100).toFixed(1)}%`;
}
