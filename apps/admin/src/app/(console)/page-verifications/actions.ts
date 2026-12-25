'use server';
import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { PageSummary, VerificationRequest } from '@/lib/types';
import {
  validUuid,
  validTarget,
  pendingTarget,
  exactDecision,
  exactPage,
  type VerificationTarget,
} from './verification-receipt';
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
const PERMISSION = 'pages:verification:decide:any';
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
export type VerificationActionResult = ActionResult & {
  check?: true;
  decided?: VerificationRequest;
  page?: PageSummary;
};
function refusal(error: unknown): VerificationActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return describeFailure(error, PERMISSION);
  return {
    error:
      'The verification action could not be confirmed. Check the current state before making another decision.',
    check: true,
  };
}
function validJustification(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length >= JUSTIFICATION_MIN &&
    value.trim().length <= REASON_MAX
  );
}
export async function decideVerification(
  target: VerificationTarget,
  approve: boolean,
  note: string,
  justification: string,
): Promise<VerificationActionResult> {
  if (!validTarget(target) || typeof approve !== 'boolean' || typeof note !== 'string')
    return { error: 'That is not a valid verification request or decision.' };
  const text = note.trim();
  if (!approve && !text) return { error: 'A rejection needs a note the page can act on.' };
  if (text.length > 1000) return { error: 'The note can be at most 1000 characters.' };
  if (!validJustification(justification))
    return {
      error: `Write an audit justification from ${JUSTIFICATION_MIN} to ${REASON_MAX} characters.`,
    };
  try {
    const queue = await api<unknown>('/api/v1/admin/page-verifications?limit=100', READ);
    if (!pendingTarget(queue, target))
      return {
        error:
          'This exact request is no longer confirmed pending. No decision was attempted. Refresh the queue.',
        check: true,
      };
  } catch (error) {
    return refusal(error);
  }
  try {
    const result = await api<unknown>(
      `/api/v1/admin/page-verifications/${target.requestId}/decision`,
      {
        method: 'POST',
        body: { approve, ...(text ? { note: text } : {}) },
        justification: justification.trim(),
        expectedStatus: 200,
      },
    );
    const decided = exactDecision(result, target, approve, text);
    if (decided)
      return {
        decided,
        success: approve
          ? 'Approved. The page now carries the verified badge.'
          : 'Rejected. The page admins can read your note and resubmit.',
      };
  } catch (error) {
    return refusal(error);
  }
  return {
    error:
      'The verification decision could not be confirmed. Refresh the queue before taking another action.',
    check: true,
  };
}
function cleanSlug(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const slug = raw.trim().replace(/^@/, '').toLowerCase();
  return SLUG.test(slug) ? slug : null;
}
export async function lookUpPage(raw: string): Promise<VerificationActionResult> {
  const slug = cleanSlug(raw);
  if (!slug) return { error: 'Enter the page’s slug — the last part of its address.' };
  try {
    const page = exactPage(
      await api<unknown>(`/api/v1/pages/by-slug/${encodeURIComponent(slug)}`, READ),
      slug,
    );
    if (!page) return { error: 'The page at that address could not be verified.' };
    if (!page.verified)
      return { page, error: `${page.name} is not verified, so there is no badge to revoke.` };
    return { page };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404)
      return { error: 'No published page has that slug.' };
    return describeFailure(error, undefined);
  }
}
export async function revokeVerification(
  pageId: string,
  slug: string,
  justification: string,
): Promise<VerificationActionResult> {
  if (!validUuid(pageId) || cleanSlug(slug) !== slug)
    return { error: 'That is not a valid page reference.' };
  if (!validJustification(justification))
    return {
      error: `Write an audit justification from ${JUSTIFICATION_MIN} to ${REASON_MAX} characters.`,
    };
  const fresh = await lookUpPage(slug);
  if (fresh.needsPasskey || fresh.needsStepUp) return fresh;
  if (fresh.page?.id !== pageId || !fresh.page.verified)
    return {
      error: 'The exact page or badge changed. No revocation was attempted. Look it up again.',
      check: true,
    };
  try {
    const page = exactPage(
      await api<unknown>(`/api/v1/admin/pages/${pageId}/verification/revoke`, {
        method: 'POST',
        justification: justification.trim(),
        expectedStatus: 200,
      }),
      slug,
      pageId,
    );
    if (page?.verified === false)
      return { page, success: 'Badge revoked. The page is no longer shown as verified.' };
  } catch (error) {
    return refusal(error);
  }
  return {
    error: 'Badge revocation could not be confirmed. Check the current page before trying again.',
    check: true,
  };
}
