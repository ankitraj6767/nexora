import type { Announcement, AnnouncementStatus } from '@/lib/types';

export function statusPill(status: AnnouncementStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'nx-pill-success';
    case 'SCHEDULED':
      return 'nx-pill-warning';
    default:
      return 'nx-pill-neutral';
  }
}

export function severityPillOf(severity: string): string {
  return severity === 'CRITICAL'
    ? 'nx-pill-danger'
    : severity === 'WARNING'
      ? 'nx-pill-warning'
      : 'nx-pill-neutral';
}

/** Targeting in one line. An empty list on an axis means everyone on that axis. */
export function describeTarget(item: Pick<Announcement, 'target'>): string {
  return [
    item.target.platforms.length ? item.target.platforms.join(', ') : 'all platforms',
    item.target.countries.length ? item.target.countries.join(', ') : 'all countries',
    item.target.locales.length ? item.target.locales.join(', ') : 'all languages',
  ].join(' · ');
}
