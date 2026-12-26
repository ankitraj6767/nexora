import type { Announcement, AnnouncementSeverity, AnnouncementTarget } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const SEVERITIES: readonly AnnouncementSeverity[] = ['INFO', 'WARNING', 'CRITICAL'];
const PLATFORMS = ['android', 'ios', 'web', 'admin'];
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}
function canonicalTarget(raw: unknown): AnnouncementTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as AnnouncementTarget;
  if (
    !strings(t.platforms) ||
    !strings(t.countries) ||
    !strings(t.locales) ||
    t.platforms.some((p) => !PLATFORMS.includes(p)) ||
    t.countries.some((c) => !/^[A-Z]{2}$/.test(c)) ||
    t.locales.some((l) => !l || l.length > 10 || l.includes('_'))
  )
    return null;
  return { platforms: [...t.platforms], countries: [...t.countries], locales: [...t.locales] };
}
export function targetOf(
  platforms: string[],
  countries: string[],
  locales: string[],
): AnnouncementTarget {
  return {
    platforms: [...new Set(platforms)],
    countries: [...new Set(countries.map((c) => c.trim().toUpperCase()).filter(Boolean))],
    locales: [...new Set(locales.map((l) => l.trim().replaceAll('_', '-')).filter(Boolean))],
  };
}
function sameTarget(a: AnnouncementTarget, b: AnnouncementTarget): boolean {
  return (['platforms', 'countries', 'locales'] as const).every(
    (key) => a[key].length === b[key].length && a[key].every((v, i) => v === b[key][i]),
  );
}
export function announcementView(raw: unknown): Announcement | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Announcement;
  const target = canonicalTarget(a.target);
  if (
    !isUuid(a.id) ||
    typeof a.title !== 'string' ||
    !a.title.trim() ||
    typeof a.body !== 'string' ||
    !a.body.trim() ||
    !SEVERITIES.includes(a.severity) ||
    !target ||
    !instant(a.startsAt) ||
    (a.endsAt != null && (!instant(a.endsAt) || Date.parse(a.endsAt) <= Date.parse(a.startsAt))) ||
    typeof a.dismissible !== 'boolean' ||
    (a.severity === 'CRITICAL' && a.dismissible) ||
    !['ACTIVE', 'SCHEDULED', 'ENDED', 'WITHDRAWN'].includes(a.status) ||
    !isUuid(a.createdBy) ||
    !instant(a.createdAt) ||
    (a.updatedBy != null && !isUuid(a.updatedBy)) ||
    !instant(a.updatedAt) ||
    (a.dismissals != null && (!Number.isSafeInteger(a.dismissals) || a.dismissals < 0)) ||
    (a.withdrawnAt != null && !instant(a.withdrawnAt)) ||
    (a.status === 'WITHDRAWN') !== (a.withdrawnAt != null)
  )
    return null;
  return {
    id: a.id,
    title: a.title,
    body: a.body,
    severity: a.severity,
    target,
    startsAt: a.startsAt,
    endsAt: a.endsAt ?? undefined,
    dismissible: a.dismissible,
    status: a.status,
    createdBy: a.createdBy,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    updatedBy: a.updatedBy ?? undefined,
    withdrawnAt: a.withdrawnAt ?? undefined,
    dismissals: a.dismissals ?? undefined,
  };
}
export function sameAnnouncement(a: Announcement, b: Announcement): boolean {
  // Derived status and dismissal counts can change without editing the announcement.
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.body === b.body &&
    a.severity === b.severity &&
    sameTarget(a.target, b.target) &&
    a.startsAt === b.startsAt &&
    a.endsAt === b.endsAt &&
    a.dismissible === b.dismissible &&
    a.createdBy === b.createdBy &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.updatedBy === b.updatedBy &&
    a.withdrawnAt === b.withdrawnAt
  );
}
export interface ExpectedAnnouncement {
  title: string;
  body: string;
  severity: AnnouncementSeverity;
  target: AnnouncementTarget;
  dismissible: boolean;
  startsAt?: string;
  endsAt?: string;
}
export function exactReceipt(
  a: Announcement,
  expected: ExpectedAnnouncement,
  actor: string,
  prior?: Announcement,
): boolean {
  return (
    a.status !== 'WITHDRAWN' &&
    !(a.status === 'ENDED' && a.endsAt == null) &&
    !(
      a.status === 'SCHEDULED' &&
      a.updatedAt &&
      Date.parse(a.startsAt) < Date.parse(a.updatedAt)
    ) &&
    !(
      a.status === 'ACTIVE' &&
      a.endsAt &&
      a.updatedAt &&
      Date.parse(a.endsAt) < Date.parse(a.updatedAt)
    ) &&
    a.updatedBy === actor &&
    (prior
      ? a.id === prior.id && a.createdBy === prior.createdBy && a.createdAt === prior.createdAt
      : a.createdBy === actor) &&
    a.title === expected.title &&
    a.body === expected.body &&
    a.severity === expected.severity &&
    sameTarget(a.target, expected.target) &&
    a.dismissible === expected.dismissible &&
    (expected.startsAt
      ? Date.parse(a.startsAt) === Date.parse(expected.startsAt)
      : prior
        ? a.startsAt === prior.startsAt
        : a.startsAt === a.createdAt) &&
    (expected.endsAt
      ? !!a.endsAt && Date.parse(a.endsAt) === Date.parse(expected.endsAt)
      : a.endsAt == null)
  );
}
