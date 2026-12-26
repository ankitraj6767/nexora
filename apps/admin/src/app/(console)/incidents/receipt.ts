import type { Incident, IncidentSeverity, IncidentStatus } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const SEVERITIES: readonly IncidentSeverity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
export const STATUSES: readonly IncidentStatus[] = ['OPEN', 'MITIGATED', 'RESOLVED'];
export const RUNBOOK = /^RB-\d{2,3}$/;
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export function incidentView(raw: unknown): Incident | null {
  if (!raw || typeof raw !== 'object') return null;
  const i = raw as Incident;
  if (
    !isUuid(i.id) ||
    typeof i.title !== 'string' ||
    !i.title.trim() ||
    !SEVERITIES.includes(i.severity) ||
    !STATUSES.includes(i.status) ||
    !instant(i.startedAt) ||
    !isUuid(i.createdBy) ||
    !instant(i.createdAt) ||
    !isUuid(i.updatedBy) ||
    !instant(i.updatedAt) ||
    (i.mitigatedAt != null && !instant(i.mitigatedAt)) ||
    (i.resolvedAt != null && !instant(i.resolvedAt)) ||
    (i.summary != null && typeof i.summary !== 'string') ||
    (i.runbookId != null && (typeof i.runbookId !== 'string' || !RUNBOOK.test(i.runbookId)))
  )
    return null;
  if (
    i.status === 'OPEN'
      ? i.mitigatedAt != null || i.resolvedAt != null
      : i.status === 'MITIGATED'
        ? i.mitigatedAt == null || i.resolvedAt != null
        : i.mitigatedAt == null || i.resolvedAt == null
  )
    return null;
  if (i.mitigatedAt && Date.parse(i.mitigatedAt) < Date.parse(i.startedAt)) return null;
  if (i.resolvedAt && i.mitigatedAt && Date.parse(i.resolvedAt) < Date.parse(i.mitigatedAt))
    return null;
  return {
    id: i.id,
    title: i.title,
    severity: i.severity,
    status: i.status,
    startedAt: i.startedAt,
    mitigatedAt: i.mitigatedAt ?? null,
    resolvedAt: i.resolvedAt ?? null,
    summary: i.summary ?? null,
    runbookId: i.runbookId ?? null,
    createdBy: i.createdBy,
    createdAt: i.createdAt,
    updatedBy: i.updatedBy,
    updatedAt: i.updatedAt,
  };
}
export function sameIncident(a: Incident, b: Incident): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.severity === b.severity &&
    a.status === b.status &&
    a.startedAt === b.startedAt &&
    a.mitigatedAt === b.mitigatedAt &&
    a.resolvedAt === b.resolvedAt &&
    a.summary === b.summary &&
    a.runbookId === b.runbookId &&
    a.createdBy === b.createdBy &&
    a.createdAt === b.createdAt &&
    a.updatedBy === b.updatedBy &&
    a.updatedAt === b.updatedAt
  );
}
export type ExpectedIncident = {
  title: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  startedAt?: string;
  summary: string | null;
  runbookId: string | null;
};
export function exactOpened(i: Incident, expected: ExpectedIncident, actor: string): boolean {
  return (
    i.title === expected.title &&
    i.severity === expected.severity &&
    i.status === 'OPEN' &&
    i.summary === expected.summary &&
    i.runbookId === expected.runbookId &&
    i.createdBy === actor &&
    i.updatedBy === actor &&
    i.createdAt === i.updatedAt &&
    (expected.startedAt
      ? Date.parse(i.startedAt) === Date.parse(expected.startedAt)
      : i.startedAt === i.createdAt)
  );
}
export function exactEdited(
  i: Incident,
  prior: Incident,
  expected: ExpectedIncident,
  actor: string,
): boolean {
  if (
    i.id !== prior.id ||
    i.createdBy !== prior.createdBy ||
    i.createdAt !== prior.createdAt ||
    i.title !== expected.title ||
    i.severity !== expected.severity ||
    i.status !== expected.status ||
    i.summary !== expected.summary ||
    i.runbookId !== expected.runbookId ||
    (expected.startedAt
      ? Date.parse(i.startedAt) !== Date.parse(expected.startedAt)
      : i.startedAt !== prior.startedAt)
  )
    return false;
  const expectedMitigated = expected.status === 'OPEN' ? null : (prior.mitigatedAt ?? i.updatedAt);
  const expectedResolved =
    expected.status === 'RESOLVED' ? (prior.resolvedAt ?? i.updatedAt) : null;
  if (i.mitigatedAt !== expectedMitigated || i.resolvedAt !== expectedResolved) return false;
  // The backend deliberately skips both write and audit when the merged content did not change.
  const unchanged =
    i.title === prior.title &&
    i.severity === prior.severity &&
    i.status === prior.status &&
    i.startedAt === prior.startedAt &&
    i.mitigatedAt === prior.mitigatedAt &&
    i.resolvedAt === prior.resolvedAt &&
    i.summary === prior.summary &&
    i.runbookId === prior.runbookId;
  return unchanged
    ? i.updatedBy === prior.updatedBy && i.updatedAt === prior.updatedAt
    : i.updatedBy === actor && Date.parse(i.updatedAt) >= Date.parse(prior.updatedAt);
}
