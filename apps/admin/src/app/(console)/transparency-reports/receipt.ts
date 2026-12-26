import type { TransparencyReport, TransparencyReportBody } from '@/lib/types';
import { isUuid, isoDate } from '@/lib/validate';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function count(value: unknown, threshold: number): boolean {
  return (
    value === `<${threshold}` ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= threshold)
  );
}
function counts(value: unknown, threshold: number): boolean {
  return object(value) && Object.values(value).every((cell) => count(cell, threshold));
}
function table(value: unknown, threshold: number): boolean {
  return object(value) && count(value.total, threshold) && counts(value.breakdown, threshold);
}
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
function bodyView(
  raw: unknown,
  start: string,
  end: string,
  threshold: number,
): TransparencyReportBody | null {
  if (
    !object(raw) ||
    raw.periodStart !== start ||
    raw.periodEnd !== end ||
    raw.suppressionThreshold !== threshold ||
    !table(raw.reports, threshold) ||
    !table(raw.cases, threshold) ||
    !object(raw.decisions) ||
    !count(raw.decisions.total, threshold) ||
    !count(raw.decisions.reversed, threshold) ||
    !counts(raw.decisions.byAction, threshold) ||
    !counts(raw.decisions.byReason, threshold) ||
    !object(raw.appeals) ||
    !count(raw.appeals.filed, threshold) ||
    !count(raw.appeals.decided, threshold) ||
    !count(raw.appeals.overturned, threshold) ||
    !counts(raw.appeals.byOutcome, threshold) ||
    !object(raw.timeToDecision) ||
    !count(raw.timeToDecision.decidedCases, threshold) ||
    (raw.timeToDecision.medianSeconds != null &&
      (typeof raw.timeToDecision.medianSeconds !== 'number' ||
        !Number.isSafeInteger(raw.timeToDecision.medianSeconds) ||
        raw.timeToDecision.medianSeconds < 0 ||
        typeof raw.timeToDecision.decidedCases !== 'number')) ||
    !object(raw.geoRestrictions) ||
    !count(raw.geoRestrictions.total, threshold) ||
    !count(raw.geoRestrictions.fromLegalNotices, threshold)
  )
    return null;
  // Preserve the entire snapshot, including future sections, for exact staff/public comparison.
  return raw as unknown as TransparencyReportBody;
}
export function reportView(raw: unknown): TransparencyReport | null {
  if (!object(raw)) return null;
  const r = raw as unknown as TransparencyReport;
  if (
    !isUuid(r.id) ||
    !isoDate(r.periodStart) ||
    !isoDate(r.periodEnd) ||
    r.periodStart > r.periodEnd ||
    !['DRAFT', 'PUBLISHED'].includes(r.status) ||
    !Number.isSafeInteger(r.suppressionThreshold) ||
    r.suppressionThreshold < 10 ||
    !isUuid(r.generatedBy) ||
    !instant(r.generatedAt) ||
    (r.status === 'DRAFT'
      ? r.publishedBy != null || r.publishedAt != null
      : !isUuid(r.publishedBy) || !instant(r.publishedAt))
  )
    return null;
  const body = bodyView(r.body, r.periodStart, r.periodEnd, r.suppressionThreshold);
  if (!body) return null;
  return {
    id: r.id,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    status: r.status,
    suppressionThreshold: r.suppressionThreshold,
    generatedBy: r.generatedBy,
    generatedAt: r.generatedAt,
    publishedBy: r.publishedBy ?? undefined,
    publishedAt: r.publishedAt ?? undefined,
    body,
  };
}
function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equalJson(v, b[i]))
    );
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equalJson(a[k], b[k]))
  );
}
export function sameSnapshot(a: TransparencyReport, b: TransparencyReport): boolean {
  return (
    a.id === b.id &&
    a.periodStart === b.periodStart &&
    a.periodEnd === b.periodEnd &&
    a.suppressionThreshold === b.suppressionThreshold &&
    a.generatedBy === b.generatedBy &&
    a.generatedAt === b.generatedAt &&
    equalJson(a.body, b.body)
  );
}
export function exactPublicReceipt(raw: unknown, report: TransparencyReport): boolean {
  if (
    !object(raw) ||
    raw.id !== report.id ||
    raw.periodStart !== report.periodStart ||
    raw.periodEnd !== report.periodEnd ||
    raw.publishedAt !== report.publishedAt ||
    raw.suppressionThreshold !== report.suppressionThreshold ||
    Object.keys(raw).some(
      (key) =>
        !['id', 'periodStart', 'periodEnd', 'publishedAt', 'suppressionThreshold', 'body'].includes(
          key,
        ),
    )
  )
    return false;
  const body = bodyView(
    raw.body,
    report.periodStart,
    report.periodEnd,
    report.suppressionThreshold,
  );
  return body !== null && equalJson(body, report.body);
}
