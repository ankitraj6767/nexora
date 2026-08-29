import type { AccountState } from './types';

/**
 * Formatting for the console.
 *
 * `Intl` only, no date library. Every value here comes from the API as an ISO instant.
 *
 * The console formats time differently from the public app on purpose. A feed says "2h ago", which is
 * right for reading. A moderation queue needs to know whether an SLA has passed, so it shows both the
 * relative distance and the absolute timestamp — a reviewer comparing two cases against a deadline
 * cannot do it from "2h ago" alone, and a reviewer reading an audit trail needs a value they can
 * quote in an incident report.
 */

/** Absolute, to the second, in the reader's zone. What an audit row shows. */
export function timestamp(iso: string | undefined, locale = 'en'): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(date);
}

/** Short absolute form for table cells, where a full timestamp is too wide. */
export function shortTimestamp(iso: string | undefined, locale = 'en'): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function relativeTime(iso: string | undefined, locale = 'en'): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const absolute = Math.abs(seconds);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });

  if (absolute < 60) {
    return formatter.format(Math.round(seconds), 'second');
  }
  if (absolute < 3600) {
    return formatter.format(Math.round(seconds / 60), 'minute');
  }
  if (absolute < 86_400) {
    return formatter.format(Math.round(seconds / 3600), 'hour');
  }
  return formatter.format(Math.round(seconds / 86_400), 'day');
}

/**
 * How long until, or how long past, a deadline.
 *
 * Signed on purpose: `overdue by 3h` and `due in 3h` are the two things a queue reader is deciding
 * between, and an unsigned "3h" makes them identical.
 */
export function deadlineLabel(iso: string | undefined): { label: string; overdue: boolean } {
  if (!iso) {
    return { label: '—', overdue: false };
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { label: '—', overdue: false };
  }
  const overdue = date.getTime() < Date.now();
  return {
    label: overdue ? `overdue ${relativeTime(iso)}` : `due ${relativeTime(iso)}`,
    overdue,
  };
}

export function compactCount(value: number | undefined, locale = 'en'): string {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return '—';
  }
  return new Intl.NumberFormat(locale, { notation: 'compact' }).format(value);
}

export function exactCount(value: number | undefined, locale = 'en'): string {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return '—';
  }
  return new Intl.NumberFormat(locale).format(value);
}

/**
 * The pill class for an account state.
 *
 * Colour is never the only signal — the pill always carries the state's text — but the mapping still
 * has to be deliberate. `SUSPENDED` is a warning rather than a danger because it is reversible and
 * time-boxed; `BANNED` and `DELETED` are danger because they are not.
 */
export function accountStatePill(state: AccountState | undefined): string {
  switch (state) {
    case 'ACTIVE':
      return 'nx-pill-success';
    case 'SUSPENDED':
    case 'DELETION_PENDING':
      return 'nx-pill-warning';
    case 'BANNED':
    case 'DELETED':
      return 'nx-pill-danger';
    default:
      return 'nx-pill-neutral';
  }
}

/**
 * The pill class for a case severity.
 *
 * 5 and 4 are danger, 3 is a warning, and everything below is neutral. That matches the queue
 * routing on the server (`PolicyCatalogue.severityQueue`) rather than being a separate opinion, so a
 * reviewer's sense of urgency lines up with where the case actually went.
 */
export function severityPill(severity: number | undefined): string {
  if (severity === undefined) {
    return 'nx-pill-neutral';
  }
  if (severity >= 4) {
    return 'nx-pill-danger';
  }
  if (severity === 3) {
    return 'nx-pill-warning';
  }
  return 'nx-pill-neutral';
}

/** Turns `HARASSMENT_OR_BULLYING` into `Harassment or bullying`. */
export function humanise(value: string | undefined): string {
  if (!value) {
    return '—';
  }
  const spaced = value.replace(/_/g, ' ').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * A shortened id for display, with the full value kept for the `title` attribute.
 *
 * UUIDs are 36 characters and a table of them is unreadable, but truncating without keeping the
 * original means a reviewer cannot copy an id into a ticket. Callers render `{short}` and set
 * `title={full}`.
 */
export function shortId(id: string | undefined): string {
  if (!id) {
    return '—';
  }
  return id.length <= 12 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}
