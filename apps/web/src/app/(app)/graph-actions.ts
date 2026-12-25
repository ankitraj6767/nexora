'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { FollowResponse, FriendRequestSendResponse } from '@/lib/types';
import type { ActionResult } from './actions';

/**
 * Social-graph mutations.
 *
 * Every action returns a result object rather than throwing, for the same reason the feed actions do:
 * an uncaught throw in a Server Action renders Next's error boundary, which would turn "this person
 * doesn't accept friend requests" into a full-page crash.
 *
 * <h2>Why each action takes a `handle`</h2>
 * The mutation itself is keyed by user id — that is what the API accepts, and a handle is mutable so
 * it would be the wrong key. The handle is passed *in addition*, purely so the action can revalidate
 * the profile page it was invoked from. Using `revalidatePath('/u/[handle]', 'page')` would invalidate
 * every profile in the cache to refresh one, which is a heavier hammer than needed.
 *
 * <h2>Restrict has no readable state</h2>
 * Restriction is invisible to its target *and* the API never reports whether it is in force —
 * `RelationshipResponse` omits the field on purpose, because an API that reported it would turn a
 * de-escalation tool into a notification. So `restrict` and `unrestrict` are offered as two explicit,
 * idempotent actions behind a confirmation that explains them, never as a toggle that would have to
 * guess its own state.
 */

/** Shared failure mapping, so every action reports the server's own message and code. */
function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/** Revalidates a profile page, and the feed when the change affects distribution. */
function refresh(handle: string | undefined, alsoFeed = false) {
  if (handle) {
    revalidatePath(`/u/${handle}`);
  }
  if (alsoFeed) {
    revalidatePath('/feed');
  }
}

const GRAPH_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unconfirmed = { ok: false, code: 'RELATIONSHIP_UNCONFIRMED' } as const;

function validGraphId(id: unknown): id is string {
  return typeof id === 'string' && GRAPH_UUID.test(id);
}

/** Only an explicit client refusal is definite. A malformed or failed transport might follow a
 * committed mutation; never announce success or replay it. */
function relationshipFailure(error: unknown, fallback: string): ActionResult {
  return error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
    ? failure(error, fallback)
    : unconfirmed;
}

// ------------------------------------------------------------------ follow

/**
 * Follows an account.
 *
 * `pending` in the response is not a failure. When the target has follow approval switched on the
 * edge is created in `PENDING`, grants no visibility, and the button must read "Requested" — so it is
 * surfaced as a distinct successful outcome rather than folded into `ok`.
 */
export async function follow(
  targetId: string,
  handle?: string,
): Promise<ActionResult & { pending?: boolean }> {
  if (!validGraphId(targetId)) return unconfirmed;
  try {
    const response = await api<FollowResponse>(`/api/v1/graph/follows/${targetId}`, {
      method: 'POST',
      expectedStatus: 200,
    });
    if (
      typeof response?.following !== 'boolean' ||
      typeof response.pending !== 'boolean' ||
      response.following === response.pending
    )
      return unconfirmed;
    refresh(handle, true);
    return { ok: true, pending: response.pending };
  } catch (error) {
    return relationshipFailure(error, 'We could not follow that account.');
  }
}

export async function unfollow(targetId: string, handle?: string): Promise<ActionResult> {
  if (!validGraphId(targetId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/graph/follows/${targetId}`, { method: 'DELETE', expectedStatus: 204 });
    refresh(handle, true);
    return { ok: true };
  } catch (error) {
    return relationshipFailure(error, 'We could not unfollow that account.');
  }
}

// ------------------------------------------------------------------ friendship

/**
 * Sends a friend request.
 *
 * Responds `ACCEPTED` rather than `PENDING` when the target had already sent one to the caller — both
 * sides want it, so the call completes the friendship instead of creating a mirrored second request.
 * The caller needs to know which happened, because the button becomes "Friends" rather than
 * "Requested".
 */
export async function sendFriendRequest(
  targetId: string,
  handle?: string,
): Promise<ActionResult & { state?: 'PENDING' | 'ACCEPTED'; requestId?: string }> {
  if (!validGraphId(targetId)) return unconfirmed;
  try {
    const response = await api<FriendRequestSendResponse>(
      `/api/v1/graph/friend-requests/${targetId}`,
      { method: 'POST', expectedStatus: 201 },
    );
    if (
      !validGraphId(response?.requestId) ||
      !['PENDING', 'ACCEPTED'].includes(response.state) ||
      response.requestId.toLowerCase() === targetId.toLowerCase()
    )
      return unconfirmed;
    refresh(handle, true);
    return { ok: true, state: response.state, requestId: response.requestId };
  } catch (error) {
    return relationshipFailure(error, 'We could not send that friend request.');
  }
}

/** Withdraws a request the caller sent. Keyed by request id, not by the other account. */
export async function cancelFriendRequest(
  requestId: string,
  handle?: string,
): Promise<ActionResult> {
  if (!validGraphId(requestId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/graph/friend-requests/${requestId}`, {
      method: 'DELETE',
      expectedStatus: 204,
    });
    refresh(handle);
    return { ok: true };
  } catch (error) {
    return relationshipFailure(error, 'We could not withdraw that request.');
  }
}

export async function acceptFriendRequest(
  requestId: string,
  handle?: string,
): Promise<ActionResult> {
  if (!validGraphId(requestId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/graph/friend-requests/${requestId}/accept`, {
      method: 'POST',
      expectedStatus: 204,
    });
    refresh(handle, true);
    revalidatePath('/requests');
    return { ok: true };
  } catch (error) {
    return relationshipFailure(error, 'We could not accept that request.');
  }
}

export async function declineFriendRequest(
  requestId: string,
  handle?: string,
): Promise<ActionResult> {
  if (!validGraphId(requestId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/graph/friend-requests/${requestId}/decline`, {
      method: 'POST',
      expectedStatus: 204,
    });
    refresh(handle);
    revalidatePath('/requests');
    return { ok: true };
  } catch (error) {
    return relationshipFailure(error, 'We could not decline that request.');
  }
}

/** Ends a friendship. Also drops close-friend grants in both directions, server-side. */
export async function unfriend(targetId: string, handle?: string): Promise<ActionResult> {
  if (!validGraphId(targetId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/graph/friends/${targetId}`, { method: 'DELETE', expectedStatus: 204 });
    refresh(handle, true);
    return { ok: true };
  } catch (error) {
    return relationshipFailure(error, 'We could not remove that friend.');
  }
}

// ------------------------------------------------------------------ follow approval

/**
 * Approves a pending follow request.
 *
 * These two actions are what make `FOLLOW_APPROVAL_REQUIRED` a real setting rather than a switch that
 * makes an account unfollowable. With the setting on, every new follow edge lands in `PENDING`, and a
 * pending edge grants no visibility — so without a way to see and approve one, turning the setting on
 * silently accumulated invisible rows forever.
 *
 * Keyed by `followId`, which is the edge, not the account.
 */
export async function approveFollowRequest(followId: string): Promise<ActionResult> {
  if (!validGraphId(followId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/graph/follow-requests/${followId}/approve`, {
      method: 'POST',
      expectedStatus: 204,
    });
    revalidatePath('/requests');
    revalidatePath('/feed');
    return { ok: true };
  } catch (error) {
    return relationshipFailure(error, 'We could not approve that request.');
  }
}

export async function rejectFollowRequest(followId: string): Promise<ActionResult> {
  if (!validGraphId(followId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/graph/follow-requests/${followId}`, {
      method: 'DELETE',
      expectedStatus: 204,
    });
    revalidatePath('/requests');
    return { ok: true };
  } catch (error) {
    return relationshipFailure(error, 'We could not decline that request.');
  }
}

// ------------------------------------------------------------------ block, mute, close friends

/**
 * Blocks an account.
 *
 * Not confirmed, not step-up protected, and not optimistic. The first two are the server's stance and
 * the right one: blocking is what somebody reaches for while being harassed, and friction there is
 * applied to the victim at the worst moment.
 *
 * Not optimistic because it is consequential and the caller navigates away on success — the profile
 * becomes a 404 to the blocker as well, since the block gate does not care which side is asking. The
 * caller is expected to redirect rather than re-render a page that no longer exists.
 */
export async function block(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/blocks/${targetId}`, { method: 'POST' });
    refresh(handle, true);
    revalidatePath('/settings/blocked');
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not block that account.');
  }
}

export async function unblock(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/blocks/${targetId}`, { method: 'DELETE' });
    refresh(handle, true);
    revalidatePath('/settings/blocked');
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not unblock that account.');
  }
}

/**
 * Mutes an account.
 *
 * No duration is passed, so the mute is indefinite. The API accepts `?days=` and the entity expires on
 * its own, which is what "mute for a week" needs — but offering the choice needs a menu rather than a
 * toggle, so this client mutes indefinitely and unmuting is one click. Noted rather than faked.
 */
export async function mute(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/mutes/${targetId}`, { method: 'POST' });
    refresh(handle, true);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not mute that account.');
  }
}

export async function unmute(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/mutes/${targetId}`, { method: 'DELETE' });
    refresh(handle, true);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not unmute that account.');
  }
}

/**
 * Restricts an account: their new comments on the caller's posts are held for the caller's review (and read
 * as published to them), and they are not told. Idempotent server-side.
 */
export async function restrict(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/restrictions/${targetId}`, { method: 'POST' });
    refresh(handle);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not restrict that account.');
  }
}

/** Lifts a restriction. Idempotent: lifting one that was never set is a no-op. */
export async function unrestrict(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/restrictions/${targetId}`, { method: 'DELETE' });
    refresh(handle);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not unrestrict that account.');
  }
}

/**
 * Adds an account to the caller's close friends.
 *
 * One-directional by design: `CLOSE_FRIENDS` means "the people the author chose", never "a mutual
 * tier". The server refuses this for a non-friend, so the control is only offered where a friendship
 * exists.
 */
export async function addCloseFriend(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/close-friends/${targetId}`, { method: 'POST' });
    refresh(handle);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not add that close friend.');
  }
}

export async function removeCloseFriend(targetId: string, handle?: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/close-friends/${targetId}`, { method: 'DELETE' });
    refresh(handle);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not remove that close friend.');
  }
}
