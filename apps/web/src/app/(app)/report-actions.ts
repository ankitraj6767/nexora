'use server';

import { api, ApiError } from '@/lib/api';
import type { ReasonOption, ReportReceipt } from '@/lib/types';
import type { ActionResult } from './actions';

/**
 * Reporting.
 *
 * <h2>What the reporter is told, and what they are not</h2>
 * On success this returns `ok` and nothing else. The server's receipt carries `severity`, `caseId`,
 * `escalated` and `contentLimited`, and none of them are passed back to the browser:
 *
 *   `severity` is the triage score. `GET /reports/reasons` omits severities specifically so nobody
 *   learns which reason gets the fastest review; echoing the resulting score would hand over the same
 *   information one step later, and a reporter who learns that "harassment" scores higher than
 *   "spam" has been taught to mis-report.
 *
 *   `caseId` and `escalated` describe another account's moderation history.
 *
 *   `contentLimited` is the one that is tempting, because it feels like good service. It is also a
 *   promise that can be reversed on review, and a reporter told "this was removed" who then sees the
 *   content restored has been misled by us rather than by the appeal.
 *
 * So the acknowledgement is deliberately plain: we have it, a person will look at it.
 */

/** The reasons a client may offer. Static per deployment, so this is safe to cache briefly. */
export async function reportReasons(): Promise<ReasonOption[]> {
  try {
    // `force-cache` is safe and correct here in a way it is not for any personalised surface: the
    // list is the platform's own policy vocabulary, identical for every viewer and every session.
    return await api<ReasonOption[]>('/api/v1/reports/reasons', { cache: 'force-cache' });
  } catch {
    // An empty list makes the form render its own error state rather than an empty <select>. The
    // caller checks for this, because a report form with no reasons must not look submittable.
    return [];
  }
}

/**
 * Files a report.
 *
 * @param targetType `POST` or `PROFILE`. `COMMENT`, `MESSAGE` and `STORY` are accepted by the schema
 *                   and resolve to nothing, so they return the same 404 as an unknown id — this client
 *                   therefore only offers the two that work. Reporting a comment is not wired up, and
 *                   a menu item that always 404s would be worse than its absence.
 * @param alsoBlock  recorded server-side because it changes the useful follow-up, and it performs the
 *                   block as part of the same call
 */
export async function fileReport(
  targetType: 'POST' | 'PROFILE',
  targetId: string,
  reason: string,
  detail: string,
  alsoBlock: boolean,
  sourceSurface: string,
): Promise<ActionResult> {
  if (reason.trim() === '') {
    return { ok: false, error: 'Choose a reason so we know what to look for.' };
  }

  try {
    await api<ReportReceipt>('/api/v1/reports', {
      method: 'POST',
      body: {
        reason,
        targetType,
        targetId,
        // Absent rather than an empty string: the field is optional and `@Size(max = 2000)` on a
        // blank string would still store a row of nothing.
        ...(detail.trim() !== '' ? { detail: detail.trim() } : {}),
        alsoBlock,
        sourceSurface,
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not send that report. Try again.' };
  }

  // No revalidation. Reporting changes nothing the reporter can see — that is the point of the
  // receipt being vague — and refreshing the page would imply otherwise.
  return { ok: true };
}
