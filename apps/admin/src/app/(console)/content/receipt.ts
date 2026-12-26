import { isUuid } from '@/lib/validate';
import type { ContentSnapshot, StaffCaseOpened } from '@/lib/types';

const sameId = (a: string, b: string) =>
  isUuid(a) && isUuid(b) && a.toLowerCase() === b.toLowerCase();

/** Only the server's exact audited target can be shown, never a mismatched snapshot. */
export function exactSnapshot(
  snapshot: ContentSnapshot | null | undefined,
  targetType: string,
  targetId: string,
): snapshot is ContentSnapshot {
  return (
    !!snapshot &&
    snapshot.targetType === targetType &&
    sameId(snapshot.targetId, targetId) &&
    Array.isArray(snapshot.labels) &&
    Array.isArray(snapshot.openCases) &&
    snapshot.openCases.every(
      (item) =>
        !!item &&
        isUuid(item.caseId) &&
        item.targetType === targetType &&
        sameId(item.targetId, targetId),
    ) &&
    typeof snapshot.readAt === 'string' &&
    Number.isFinite(Date.parse(snapshot.readAt))
  );
}

/** Native status must agree with the body, not infer creation from a generic successful response. */
export function statusForOpenedBody(body: unknown): number | undefined {
  if (!body || typeof body !== 'object' || !('created' in body)) return undefined;
  return body.created === true ? 201 : body.created === false ? 200 : undefined;
}

/** An inaccessible existing summary is intentionally withheld. Never request it as a post-write readback. */
export function exactOpened(
  opened: StaffCaseOpened | null | undefined,
  targetType: string,
  targetId: string,
  reason: string,
  severity: number | null,
): opened is StaffCaseOpened {
  if (
    !opened ||
    !isUuid(opened.caseId) ||
    typeof opened.created !== 'boolean' ||
    typeof opened.contained !== 'boolean'
  )
    return false;
  if (!opened.created && opened.contained) return false;
  const summary = opened.summary;
  if (summary == null) return !opened.created;
  if (
    !sameId(summary.caseId, opened.caseId) ||
    !sameId(summary.targetId, targetId) ||
    summary.targetType !== targetType ||
    !['OPEN', 'IN_REVIEW', 'REOPENED'].includes(summary.status) ||
    typeof summary.reason !== 'string' ||
    !Number.isInteger(summary.severity) ||
    summary.severity < 1 ||
    summary.severity > 5 ||
    typeof summary.queueName !== 'string'
  )
    return false;
  return (
    !opened.created ||
    (summary.status === 'OPEN' &&
      summary.reason === reason &&
      (severity === null || summary.severity >= severity))
  );
}
