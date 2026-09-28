'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { isoDate, isUuid } from '@/lib/validate';
import type { TransparencyReport } from '@/lib/types';

/**
 * Transparency report writes: generate a draft, and publish one.
 *
 * <h2>The server is the validator for the period</h2>
 * "The last day must be before today (UTC)" and "at most 366 days" are enforced by
 * `TransparencyReportService.validatePeriod`, and its field errors (`periodEnd` → `NOT_COMPLETE`,
 * `TOO_LONG`, `BEFORE_START`) come back through `describeFailure` keyed by field, so the form places them
 * next to the input that caused them. This only checks that both values are real calendar dates, because
 * "today" in the browser's zone is not the server's UTC day and a second opinion here would disagree with
 * it for part of every day.
 */

const PERMISSION = 'admin:transparency-report:write';

export async function generateReport(
  periodStart: string,
  periodEnd: string,
): Promise<ActionResult & { report?: TransparencyReport }> {
  const fieldErrors: Record<string, string> = {};
  const start = isoDate(periodStart);
  const end = isoDate(periodEnd);
  if (!start) {
    fieldErrors.periodStart = 'Choose the first day of the period.';
  }
  if (!end) {
    fieldErrors.periodEnd = 'Choose the last day of the period.';
  }
  if (!start || !end) {
    return { error: 'Fix the highlighted fields.', fieldErrors };
  }

  let report: TransparencyReport;
  try {
    report = await api<TransparencyReport>('/api/v1/admin/transparency-reports', {
      method: 'POST',
      body: { periodStart: start, periodEnd: end },
    });
  } catch (error) {
    return describeFailure(error, PERMISSION);
  }
  revalidatePath('/transparency-reports');
  return {
    report,
    success: `Draft generated for ${report.periodStart} to ${report.periodEnd}. It is not public until it is published.`,
  };
}

/** Publishes a draft. Idempotent on the server: publishing a published report returns it unchanged. */
export async function publishReport(reportId: string): Promise<ActionResult> {
  if (!isUuid(reportId)) {
    return { error: 'That is not a valid id.' };
  }
  let report: TransparencyReport;
  try {
    report = await api<TransparencyReport>(
      `/api/v1/admin/transparency-reports/${encodeURIComponent(reportId)}/publish`,
      { method: 'POST' },
    );
  } catch (error) {
    return describeFailure(error, PERMISSION);
  }
  revalidatePath('/transparency-reports');
  revalidatePath(`/transparency-reports/${reportId}`);
  return {
    success:
      report.status === 'PUBLISHED'
        ? 'Published. Anyone can now read this report, signed in or not.'
        : 'The server did not report it as published. Reload to see its current state.',
  };
}
