'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure } from '@/lib/action-result';
import type { ClaimedCase } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export interface ClaimState {
  error?: string;
  /** Set only for a native 204. */
  nothingToClaim?: true;
  checkClaim?: true;
  claimed?: { caseId: string; lockToken: string };
}

const uncertainClaim = (): ClaimState => ({
  error: 'We could not confirm the claim. Review your assigned cases before claiming again.',
  checkClaim: true,
});

const uncertainStatus = (error: ApiError) =>
  (error.status >= 200 && error.status < 300) ||
  error.status === 408 ||
  error.status === 409 ||
  error.status >= 500;

/** Only a native 204 means nothing is eligible; a malformed 200 requires read-only reconciliation. */
export async function claimNext(queueName: string): Promise<ClaimState> {
  if (typeof queueName !== 'string' || !queueName.trim()) {
    return { error: 'Choose a queue first.' };
  }
  let claimed: ClaimedCase | undefined;
  try {
    claimed = await api<ClaimedCase | undefined>(
      `/api/v1/moderation/queues/${encodeURIComponent(queueName)}/claim`,
      { method: 'POST', expectedStatuses: [200, 204] },
    );
  } catch (error) {
    if (error instanceof ApiError && !uncertainStatus(error)) {
      return { error: error.message };
    }
    return uncertainClaim();
  }

  if (claimed === undefined) return { nothingToClaim: true };
  const summary = claimed?.detail?.summary;
  if (
    !isUuid(summary?.caseId) ||
    summary.queueName !== queueName ||
    summary.status !== 'IN_REVIEW' ||
    claimed.detail.assignedToYou !== true ||
    !isUuid(claimed.lockToken) ||
    typeof claimed.lockExpiresAt !== 'string' ||
    !Number.isFinite(Date.parse(claimed.lockExpiresAt)) ||
    Date.parse(claimed.lockExpiresAt) <= Date.now()
  )
    return uncertainClaim();

  /*
   * The lock token travels in the URL.
   *
   * It is not a bearer credential: it is a claim receipt, valid only for the reviewer who holds the
   * case and only until the lock expires. Presenting it with a decision is what stops a reviewer whose
   * twenty minutes lapsed overwriting a colleague's work from a stale page.
   *
   * Putting it in the URL is a deliberate trade. It lands in browser history, which is why the console
   * sends `Referrer-Policy: no-referrer` — so it cannot leak to a third party — and why it is scoped to
   * one case with a short expiry. The alternative, holding it in a client store, loses it on a refresh
   * and leaves the case locked until the reaper runs, which is worse for the queue and for the reviewer.
   */
  return { claimed: { caseId: summary.caseId, lockToken: claimed.lockToken } };
}

export interface ReleaseState {
  error?: string;
  released?: true;
  /** Refresh the case to establish whether this reviewer still holds it. */
  checkClaim?: boolean;
}

/**
 * Releases a claim without requiring the decision's lock token.
 *
 * Return to the queue only on a successful response. On a transport failure, the request may have
 * reached the server, so a second release could affect a newly claimed case. Ask the reviewer to
 * refresh the assignment instead. A definite refusal remains on the current screen with its reason.
 */
export async function releaseCase(caseId: string): Promise<ReleaseState> {
  if (!isUuid(caseId)) return { error: 'Invalid case.' };
  try {
    const receipt = await api<void>(
      `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/release`,
      {
        method: 'POST',
        expectedStatus: 204,
      },
    );
    if (receipt !== undefined) throw new ApiError(204, undefined, 'Unexpected receipt');
  } catch (error) {
    if (!(error instanceof ApiError) || uncertainStatus(error)) {
      return {
        error:
          'We could not confirm the claim was released. Reload this case to check its assignment before trying again.',
        checkClaim: true,
      };
    }
    if (
      error.code === 'CASE_NOT_ASSIGNED' ||
      error.code === 'CASE_NOT_FOUND' ||
      error.status === 404
    ) {
      return { error: error.message, checkClaim: true };
    }
    return {
      error: describeFailure(error, 'moderation:case:release').error ?? error.message,
    };
  }
  return { released: true };
}
