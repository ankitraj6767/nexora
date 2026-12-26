'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { isoDate, isUuid } from '@/lib/validate';
import type { ProfileView, TransparencyReport } from '@/lib/types';
import { exactPublicReceipt, reportView, sameSnapshot } from './receipt';

const PERMISSION = 'admin:transparency-report:write';
const PATH = '/api/v1/admin/transparency-reports';
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
type ReportResult = ActionResult & { report?: TransparencyReport; check?: true };
function unconfirmed(written: boolean): ReportResult {
  return {
    check: true,
    error: written
      ? 'The report action could not be confirmed. Read the current report list or detail before another decision.'
      : 'The current report or staff actor could not be confirmed. No write was attempted. Read the current report first.',
  };
}
function refusal(error: unknown, written: boolean): ReportResult {
  if (
    error instanceof ApiError &&
    ((error.status === 400 && error.code === 'VALIDATION_FAILED' && error.fieldErrors.length > 0) ||
      (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
      (error.status === 403 && ['FORBIDDEN', 'MFA_REQUIRED'].includes(error.code)))
  )
    return describeFailure(error, PERMISSION);
  return unconfirmed(written);
}
export async function generateReport(
  periodStart: string,
  periodEnd: string,
): Promise<ReportResult> {
  const fieldErrors: Record<string, string> = {};
  const start = isoDate(periodStart),
    end = isoDate(periodEnd);
  if (!start) fieldErrors.periodStart = 'Choose the first day of the period.';
  if (!end) fieldErrors.periodEnd = 'Choose the last day of the period.';
  if (!start || !end) return { error: 'Fix the highlighted fields.', fieldErrors };
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', READ);
    if (!isUuid(me?.userId))
      return { error: 'The staff actor could not be confirmed. No generation was attempted.' };
    actor = me.userId;
  } catch (error) {
    return refusal(error, false);
  }
  try {
    const report = reportView(
      await api<unknown>(PATH, {
        method: 'POST',
        expectedStatus: 201,
        body: { periodStart: start, periodEnd: end },
      }),
    );
    if (
      report?.status !== 'DRAFT' ||
      report.generatedBy !== actor ||
      report.periodStart !== start ||
      report.periodEnd !== end
    )
      return unconfirmed(true);
    return {
      report,
      success: `Draft generated for ${report.periodStart} to ${report.periodEnd}. It is not public until it is published.`,
    };
  } catch (error) {
    return refusal(error, true);
  }
}
export async function readReport(displayed: TransparencyReport): Promise<ReportResult> {
  const target = reportView(displayed);
  if (!target) return { error: 'The displayed report is invalid.' };
  try {
    const report = reportView(await api<unknown>(`${PATH}/${encodeURIComponent(target.id)}`, READ));
    if (!report || !sameSnapshot(report, target)) return unconfirmed(false);
    if (report.status === 'PUBLISHED') {
      const result = await api<unknown>(
        `/api/v1/transparency/reports/${encodeURIComponent(target.id)}`,
        { ...READ, anonymous: true },
      );
      if (!exactPublicReceipt(result, report)) return unconfirmed(false);
    }
    return { report };
  } catch (error) {
    return refusal(error, false);
  }
}
export async function publishReport(displayed: TransparencyReport): Promise<ReportResult> {
  const target = reportView(displayed);
  if (target?.status !== 'DRAFT') return { error: 'That is not a valid draft report.' };
  const path = `${PATH}/${encodeURIComponent(target.id)}`;
  try {
    const fresh = reportView(await api<unknown>(path, READ));
    if (fresh?.status !== 'DRAFT' || !sameSnapshot(fresh, target)) return unconfirmed(false);
  } catch (error) {
    return refusal(error, false);
  }
  let report: TransparencyReport | null;
  try {
    report = reportView(
      await api<unknown>(`${path}/publish`, { method: 'POST', expectedStatus: 200 }),
    );
    if (report?.status !== 'PUBLISHED' || !sameSnapshot(report, target)) return unconfirmed(true);
  } catch (error) {
    return refusal(error, true);
  }
  try {
    const publiclyReadable = await api<unknown>(
      `/api/v1/transparency/reports/${encodeURIComponent(target.id)}`,
      { ...READ, anonymous: true },
    );
    if (!exactPublicReceipt(publiclyReadable, report)) return unconfirmed(true);
    return { report, success: 'Published. Anyone can now read this report, signed in or not.' };
  } catch {
    return unconfirmed(true);
  }
}
