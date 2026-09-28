import en from '@/i18n/messages/en.json';
import type { MessageKey, Translator } from '@/i18n/translate';
import type { TransparencyCell } from './types';

/**
 * Presentation helpers for the public transparency reports (`/transparency`).
 *
 * <h2>Suppressed cells are shown exactly as published</h2>
 * The API never sends a small count: a cell under the threshold arrives as the string `"<10"` and holds no
 * value at all. `formatCell` passes that string through untouched — no rounding it to zero, no dash, no
 * "fewer than" rewording that could drift from what the report actually says. The pages carry a note
 * explaining what the marker means.
 */

export type TransparencyDimension = 'reason' | 'source' | 'action' | 'outcome';

const LABELLED: Record<TransparencyDimension, Record<string, string>> = {
  reason: en.transparency.reason,
  source: en.transparency.source,
  action: en.transparency.action,
  outcome: en.transparency.outcome,
};

/**
 * A readable name for a breakdown category.
 *
 * The report lists every category the server knew when it was generated, plus any value the database held
 * that the enum no longer names (and `UNKNOWN` for a null). So an unlabelled name is expected in an old
 * report, and is sentence-cased rather than dropped: a hidden row would make the table disagree with its total.
 */
export function categoryLabel(
  t: Translator,
  dimension: TransparencyDimension,
  name: string,
): string {
  if (name === 'UNKNOWN') {
    return t('transparency.unknown');
  }
  if (Object.hasOwn(LABELLED[dimension], name)) {
    return t(`transparency.${dimension}.${name}` as MessageKey);
  }
  const words = name.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One published figure: grouped digits for a count, the suppression marker verbatim otherwise. */
export function formatCell(cell: TransparencyCell | undefined | null, locale: string): string {
  if (typeof cell === 'number') {
    return new Intl.NumberFormat(locale).format(cell);
  }
  if (typeof cell === 'string' && cell !== '') {
    return cell;
  }
  return '—';
}

/**
 * A report period day (`YYYY-MM-DD`, a UTC calendar day) in the reader's language.
 *
 * Formatted in UTC on purpose: the period is defined in UTC, and formatting midnight UTC in a western zone
 * would print the previous day.
 */
export function formatDay(day: string, locale: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return day;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(date);
}

/** A median duration, in the largest unit that keeps it readable: minutes, then hours, then days. */
export function formatDuration(seconds: number, locale: string): string {
  const [unit, value] =
    seconds < 60 * 60
      ? (['minute', seconds / 60] as const)
      : seconds < 48 * 60 * 60
        ? (['hour', seconds / 3600] as const)
        : (['day', seconds / 86_400] as const);
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit,
    unitDisplay: 'long',
    maximumFractionDigits: 1,
  }).format(value);
}

/** Report ids are UUIDs; anything else is a 404 without a round trip (the API would answer 400). */
export function isReportId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
