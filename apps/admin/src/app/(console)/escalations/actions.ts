'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Confirms a severe decision as the second approver.
 *
 * <h2>What the server checks, in the order a reviewer is likely to hit it</h2>
 * The route needs `moderation:decision:create:severe`; the service then requires the confirmer to hold
 * `SENIOR_MODERATOR` or `TRUST_SAFETY_ADMIN`, to not be the person who made the decision, and to not be
 * its subject. Each is a `403` whose wording is the server's. A two-person control the first person can
 * satisfy is a one-person control with extra steps, which is why none of that is relaxed here.
 */
export async function confirmDecision(decisionId: string): Promise<ActionResult> {
  if (!UUID.test(decisionId)) {
    return { error: 'That is not a valid decision id.' };
  }
  try {
    const receipt = await api<void>(
      `/api/v1/moderation/decisions/${encodeURIComponent(decisionId)}/confirm`,
      {
        method: 'POST',
        expectedStatus: 204,
      },
    );
    if (receipt !== undefined) throw new ApiError(204, undefined, 'Unexpected receipt');
  } catch (error) {
    if (error instanceof ApiError && error.code === 'CONFLICT')
      return describeFailure(error, 'moderation:decision:create:severe');
    if (
      !(error instanceof ApiError) ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300) ||
      [408, 409].includes(error.status)
    ) {
      return {
        actionUnconfirmed: true,
        error:
          'We could not confirm the decision approval. Refresh the confirmation queue and review the case before trying again.',
      };
    }
    return describeFailure(error, 'moderation:decision:create:severe');
  }
  /*
   * No revalidatePath. A revalidation from a Server Action re-renders the current page, and this item
   * leaves the list it is rendered in once decided — so the row, and the outcome it is showing, would
   * unmount before anybody could read it. The page is dynamic and uncached, so the next navigation
   * reads the queue fresh anyway.
   */
  return {
    success:
      'Confirmation accepted. The decision was approved for enforcement; an appeal may still reverse it.',
  };
}
