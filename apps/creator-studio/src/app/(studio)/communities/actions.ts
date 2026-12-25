'use server';

import { api, ApiError } from '@/lib/api';

/**
 * Community moderation actions: join requests and held posts.
 *
 * Each is one route on `CommunityModerationController` or `PostController`, and each is enforced there —
 * the community's own `MODERATOR` or `OWNER` role, checked per community on every call. Nothing here
 * decides locally who may act; a refusal is returned in the server's words.
 *
 * Plain async functions rather than form actions, because every control sits behind a confirmation and
 * the list updates in place. Ids are validated and encoded, since a Server Action accepts whatever is
 * posted to it.
 */
export interface ModerationResult {
  error?: string;
  success?: string;
  check?: true;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function failure(error: unknown): ModerationResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  ) {
    if (error.isForbidden) {
      return { error: `${error.message} Only this community's moderators and owner can do this.` };
    }
    return { error: error.readable };
  }
  return {
    error:
      'The moderation decision could not be confirmed. Refresh the queue to check its current state before trying again.',
    check: true,
  };
}

async function run(
  communityId: string,
  itemId: string,
  path: string,
  body: unknown,
  success: string,
): Promise<ModerationResult> {
  if (
    typeof communityId !== 'string' ||
    typeof itemId !== 'string' ||
    !UUID.test(communityId) ||
    !UUID.test(itemId)
  ) {
    return { error: 'That is not a valid reference.' };
  }
  try {
    await api<void>(path, {
      method: 'POST',
      ...(body === undefined ? {} : { body }),
      expectedStatus: 204,
    });
  } catch (error) {
    return failure(error);
  }
  /*
   * No revalidatePath. A revalidation from a Server Action re-renders the current page, and the request or
   * post leaves the list it is rendered in once decided — so the row, and the outcome it is showing, would
   * unmount before anybody could read it. The page is dynamic and uncached, so the next navigation
   * reads the queue fresh anyway.
   */
  return { success };
}

export async function approveJoinRequest(
  communityId: string,
  requestId: string,
): Promise<ModerationResult> {
  return run(
    communityId,
    requestId,
    `/api/v1/communities/${encodeURIComponent(communityId)}/join-requests/${encodeURIComponent(requestId)}/approve`,
    undefined,
    'Approved. They are now a member.',
  );
}

/**
 * Denies a join request.
 *
 * The `reason` is for co-moderators and is never shown to the applicant — the server does not notify
 * them at all; the request simply leaves their pending list. Optional, at most 500 characters.
 */
export async function denyJoinRequest(
  communityId: string,
  requestId: string,
  reason: string,
): Promise<ModerationResult> {
  if (typeof reason !== 'string') return { error: 'The moderator note is invalid.' };
  const trimmed = reason.trim();
  if (trimmed.length > 500) {
    return { error: 'The note can be at most 500 characters.' };
  }
  return run(
    communityId,
    requestId,
    `/api/v1/communities/${encodeURIComponent(communityId)}/join-requests/${encodeURIComponent(requestId)}/deny`,
    trimmed ? { reason: trimmed } : undefined,
    'Denied. The applicant is not notified.',
  );
}

export async function approvePendingPost(
  communityId: string,
  postId: string,
): Promise<ModerationResult> {
  return run(
    communityId,
    postId,
    `/api/v1/posts/community/${encodeURIComponent(communityId)}/pending/${encodeURIComponent(postId)}/approve`,
    undefined,
    'Published to the community.',
  );
}

export async function rejectPendingPost(
  communityId: string,
  postId: string,
): Promise<ModerationResult> {
  return run(
    communityId,
    postId,
    `/api/v1/posts/community/${encodeURIComponent(communityId)}/pending/${encodeURIComponent(postId)}/reject`,
    undefined,
    'Rejected. The author is not notified; it leaves their pending list.',
  );
}
