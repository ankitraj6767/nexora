'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import type { ClaimedCase } from '@/lib/types';

export interface ClaimState {
  error?: string;
  /** Set when the queue held nothing this reviewer may take. Not an error. */
  nothingToClaim?: boolean;
}

/**
 * Claims the next case in a queue and goes to it.
 *
 * <h2>`204` is a normal outcome, not a failure</h2>
 * The server answers `204 No Content` when the queue holds nothing this reviewer may take — because
 * it is empty, because everything in it is already claimed, or because the only cases left are in a
 * category this reviewer has opted out of on wellbeing grounds. Those are all "nothing for you", and
 * the API deliberately makes that a different status rather than an empty object so a client does not
 * have to inspect a body to tell it from a claim.
 *
 * `api<T>` returns `undefined` for a 204, so the check below is on the value, not on a status code the
 * seam has already consumed.
 */
export async function claimNext(queueName: string): Promise<ClaimState> {
  let claimed: ClaimedCase | undefined;
  try {
    claimed = await api<ClaimedCase | undefined>(
      `/api/v1/moderation/queues/${encodeURIComponent(queueName)}/claim`,
      { method: 'POST' },
    );
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  if (!claimed?.detail?.summary?.caseId) {
    return { nothingToClaim: true };
  }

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
  redirect(`/cases/${claimed.detail.summary.caseId}?lock=${encodeURIComponent(claimed.lockToken)}`);
}

/**
 * Releases a claim.
 *
 * Does not require the lock token, matching the server. Releasing is the safe direction — the worst
 * outcome is somebody else picking the case up — whereas requiring a token would leave a reviewer with
 * a stale page unable to put a case back, so it would sit locked until the reaper ran.
 */
export async function releaseCase(caseId: string): Promise<void> {
  try {
    await api<void>(`/api/v1/moderation/cases/${encodeURIComponent(caseId)}/release`, {
      method: 'POST',
    });
  } catch {
    // Already released, already decided, or never held. None of those should keep a reviewer on a page
    // they are trying to leave.
  }
  revalidatePath('/queues');
  redirect('/queues');
}
