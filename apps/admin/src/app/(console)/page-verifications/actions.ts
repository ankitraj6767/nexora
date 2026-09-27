'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN } from '@/lib/limits';
import type { PageSummary, VerificationRequest } from '@/lib/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `PageEntity.SLUG`. */
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
const PERMISSION = 'pages:verification:decide:any';

/**
 * Approves or rejects a verification request.
 *
 * <h2>Two pieces of text with two readers</h2>
 * The `note` is the decision note stored on the request — the page's admins see it, and for a rejection
 * it is required, because a rejection with no reason is one the requester cannot act on, so they resubmit
 * and the queue grows. The `justification` is the `X-Nexora-Justification` header the route requires
 * (twenty characters, enforced by the interceptor) and lands on the audit row. Conflating them would put
 * internal reasoning in front of the requester, or requester-facing prose in the audit trail.
 */
export async function decideVerification(
  requestId: string,
  approve: boolean,
  note: string,
  justification: string,
): Promise<ActionResult & { decided?: VerificationRequest }> {
  if (!UUID.test(requestId)) {
    return { error: 'That is not a valid request id.' };
  }
  const trimmedNote = note.trim();
  if (!approve && trimmedNote.length === 0) {
    return { error: 'A rejection needs a note the page can act on.' };
  }
  if (trimmedNote.length > 1000) {
    return { error: 'The note can be at most 1000 characters.' };
  }
  if (justification.trim().length < JUSTIFICATION_MIN) {
    return { error: `Write at least ${JUSTIFICATION_MIN} characters of audit justification.` };
  }
  let decided: VerificationRequest;
  try {
    decided = await api<VerificationRequest>(
      `/api/v1/admin/page-verifications/${encodeURIComponent(requestId)}/decision`,
      {
        method: 'POST',
        body: { approve, ...(trimmedNote ? { note: trimmedNote } : {}) },
        justification: justification.trim(),
      },
    );
  } catch (error) {
    return describeFailure(error, PERMISSION);
  }
  /*
   * No revalidatePath. A revalidation from a Server Action re-renders the current page, and this item
   * leaves the list it is rendered in once decided — so the row, and the outcome it is showing, would
   * unmount before anybody could read it. The page is dynamic and uncached, so the next navigation
   * reads the queue fresh anyway.
   */
  return {
    decided,
    success: approve
      ? 'Approved. The page now carries the verified badge.'
      : 'Rejected. The page admins can read your note and resubmit.',
  };
}

/**
 * Removes a page's badge, found by slug.
 *
 * Separate from rejecting a request because it acts on the *page*: a verified page later found to be
 * impersonating somebody has no pending request to reject. The slug is resolved through the public page
 * read first, so the reviewer confirms against a name rather than a UUID they pasted.
 */
export async function lookUpPage(slug: string): Promise<ActionResult & { page?: PageSummary }> {
  const cleaned = slug.trim().replace(/^@/, '').toLowerCase();
  if (!SLUG.test(cleaned)) {
    return { error: 'Enter the page’s slug — the last part of its address.' };
  }
  try {
    const page = await api<PageSummary>(`/api/v1/pages/by-slug/${encodeURIComponent(cleaned)}`);
    if (!page.verified) {
      return { page, error: `${page.name} is not verified, so there is no badge to revoke.` };
    }
    return { page };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { error: 'No published page has that slug.' };
    }
    return describeFailure(error, undefined);
  }
}

export async function revokeVerification(
  pageId: string,
  justification: string,
): Promise<ActionResult> {
  if (!UUID.test(pageId)) {
    return { error: 'That is not a valid page id.' };
  }
  if (justification.trim().length < JUSTIFICATION_MIN) {
    return { error: `Write at least ${JUSTIFICATION_MIN} characters of audit justification.` };
  }
  try {
    await api<unknown>(`/api/v1/admin/pages/${encodeURIComponent(pageId)}/verification/revoke`, {
      method: 'POST',
      justification: justification.trim(),
    });
  } catch (error) {
    return describeFailure(error, PERMISSION);
  }
  revalidatePath('/page-verifications');
  return { success: 'Badge revoked. The page is no longer shown as verified.' };
}
