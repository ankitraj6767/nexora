'use server';

import { api, ApiError } from '@/lib/api';
import type { CommunityView, ProfileView, ReasonOption } from '@/lib/types';
import { communityReportOwner } from '@/lib/community-report-scope';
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

export type ReportTarget =
  | 'POST'
  | 'PROFILE'
  | 'COMMENT'
  | 'MESSAGE'
  | 'STORY'
  | 'SHORT_VIDEO'
  | 'COMMUNITY';
const SUPPORTED_TARGETS = new Set<ReportTarget>([
  'POST',
  'PROFILE',
  'COMMENT',
  'MESSAGE',
  'STORY',
  'SHORT_VIDEO',
  'COMMUNITY',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNCONFIRMED = {
  ok: false,
  code: 'REPORT_WRITE_UNCONFIRMED',
  error: 'We could not confirm whether your report was received.',
} as const;
const SCOPE_CHANGED = { ok: false, code: 'REPORT_SCOPE_CHANGED' } as const;

function confirmsReceipt(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const receipt = value as Record<string, unknown>;
  return (
    typeof receipt.reportId === 'string' &&
    UUID.test(receipt.reportId) &&
    typeof receipt.caseId === 'string' &&
    UUID.test(receipt.caseId) &&
    typeof receipt.severity === 'number' &&
    Number.isInteger(receipt.severity) &&
    typeof receipt.escalated === 'boolean' &&
    typeof receipt.contentLimited === 'boolean'
  );
}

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
 * @param targetType A current privacy-gated target type. SHORT_VIDEO resolves to the readable
 *                   companion POST; COMMUNITY identifies the canonical visible community shell.
 *                   PAGE is not offered.
 * @param alsoBlock  report metadata only. Filing does not block the account, and the Web report
 *                   dialog does not claim a block.
 */
export async function fileReport(
  targetType: ReportTarget,
  targetId: string,
  reason: string,
  detail: string,
  alsoBlock: boolean,
  sourceSurface: string,
  expectedViewerId: string,
  expectedCommunityOwnerId?: string,
): Promise<ActionResult> {
  if (typeof reason !== 'string' || reason.trim() === '') {
    return { ok: false, error: 'Choose a reason so we know what to look for.' };
  }

  if (
    !SUPPORTED_TARGETS.has(targetType) ||
    typeof targetId !== 'string' ||
    !UUID.test(targetId) ||
    typeof expectedViewerId !== 'string' ||
    !UUID.test(expectedViewerId) ||
    typeof detail !== 'string' ||
    Array.from(detail).length > 2000 ||
    typeof sourceSurface !== 'string' ||
    !sourceSurface.trim() ||
    (targetType === 'COMMUNITY' &&
      (typeof expectedCommunityOwnerId !== 'string' ||
        !UUID.test(expectedCommunityOwnerId) ||
        expectedCommunityOwnerId === expectedViewerId ||
        alsoBlock !== false ||
        sourceSurface !== 'COMMUNITY_SHELL'))
  )
    return SCOPE_CHANGED;
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (viewer?.userId !== expectedViewerId) return SCOPE_CHANGED;
    if (targetType === 'COMMUNITY') {
      const community = await api<CommunityView>(`/api/v1/communities/${targetId}`, {
        expectedStatus: 200,
        rejectRedirect: true,
      });
      if (
        community?.id !== targetId ||
        communityReportOwner(community, expectedViewerId) !== expectedCommunityOwnerId
      )
        return SCOPE_CHANGED;
    }
  } catch {
    return SCOPE_CHANGED;
  }
  try {
    let completeJson = false;
    const receipt = await api<unknown>('/api/v1/reports', {
      method: 'POST',
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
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
    if (!completeJson || !confirmsReceipt(receipt)) return UNCONFIRMED;
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      if (targetType === 'COMMUNITY') {
        if (error.status === 409 && error.code === 'ALREADY_REPORTED')
          return { ok: false, code: 'ALREADY_REPORTED' };
        if ([401, 403, 404, 409].includes(error.status)) return SCOPE_CHANGED;
      }
      return { ok: false, error: error.message, code: error.code };
    }
    return UNCONFIRMED;
  }

  // No revalidation. Reporting changes nothing the reporter can see — that is the point of the
  // receipt being vague — and refreshing the page would imply otherwise.
  return { ok: true };
}
