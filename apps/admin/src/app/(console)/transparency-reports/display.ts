import type { TransparencyCell, TransparencyReportStatus } from '@/lib/types';

/** Draft is neutral; published is the success state, and the one that cannot be taken back. */
export function reportStatusPill(status: TransparencyReportStatus): string {
  return status === 'PUBLISHED' ? 'nx-pill-success' : 'nx-pill-neutral';
}

export function reportStatusLabel(status: TransparencyReportStatus): string {
  return status === 'PUBLISHED' ? 'Published' : 'Draft';
}

/**
 * One published figure. A suppressed cell (`"<10"`) is shown exactly as stored — it is what the public
 * copy says, and rewriting it as "fewer than ten" or a dash would make the staff view disagree with it.
 */
export function cellText(cell: TransparencyCell | null | undefined): string {
  if (typeof cell === 'number') {
    return new Intl.NumberFormat('en').format(cell);
  }
  if (typeof cell === 'string' && cell !== '') {
    return cell;
  }
  return '—';
}

export function isSuppressed(cell: TransparencyCell | null | undefined): boolean {
  return typeof cell === 'string';
}

/** A median decision time in the largest units that keep it readable: "3 d 4 h", "2 h 5 min", "40 s". */
export function durationText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) {
    return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  }
  if (minutes > 0) {
    return `${minutes} min`;
  }
  return `${total} s`;
}

/** `YYYY-MM-DD` for a UTC date. */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * The form's defaults: the previous calendar month, UTC, which is always complete — and the last day a
 * report may cover (yesterday, UTC).
 */
export function periodDefaults(now = new Date()): {
  start: string;
  end: string;
  latestEnd: string;
} {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  const yesterday = new Date(Date.UTC(year, month, now.getUTCDate() - 1));
  return { start: utcDay(start), end: utcDay(end), latestEnd: utcDay(yesterday) };
}

/** A period as a reader says it: "1 Jun 2025 – 30 Jun 2025". Formatted in UTC, the zone the days are in. */
export function periodText(start: string, end: string): string {
  const format = (value: string) => {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime())
      ? value
      : new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
  };
  return `${format(start)} – ${format(end)}`;
}
