'use server';

import { api, ApiError } from '@/lib/api';
import type { CommunityView, ProfileView, PostView } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';
import { exactModerationAuthority, validModerationScope } from '@/lib/community-moderation-receipt';
import { exactLiveCommunityPost, visiblePinIds, type PinScope } from '@/lib/community-pin-receipt';

type Result = ActionResult & { unconfirmed?: boolean; pinIds?: string[] };
const unknown = { ok: false, unconfirmed: true } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const read = { expectedStatus: 200, rejectRedirect: true } as const;
async function currentPins(scope: PinScope): Promise<string[] | null> {
  if (
    !validModerationScope(scope) ||
    typeof scope.postId !== 'string' ||
    !UUID.test(scope.postId) ||
    typeof scope.pinned !== 'boolean'
  )
    return null;
  try {
    const actor = await api<ProfileView>('/api/v1/users/me', read);
    if (actor?.userId !== scope.viewerId) return null;
    const community = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, read);
    if (!exactModerationAuthority(scope, community)) return null;
    const post = await api<PostView>(`/api/v1/posts/${scope.postId}`, read);
    if (!exactLiveCommunityPost(post, scope.communityId, scope.postId)) return null;
    const ids = visiblePinIds(
      await api<PostView[]>(`/api/v1/communities/${scope.communityId}/pins`, read),
      scope.communityId,
    );
    return ids?.includes(scope.postId) === scope.pinned ? ids : null;
  } catch {
    return null;
  }
}
function failure(error: unknown): Result {
  if (error instanceof ApiError && [400, 422].includes(error.status))
    return {
      ok: false,
      error: error.fieldMessage('postId') ?? error.message,
      code: error.fieldCode('postId') ?? error.code,
    };
  return unknown;
}
export async function pinCommunityPost(scope: PinScope): Promise<Result> {
  if (scope?.pinned !== false || !(await currentPins(scope))) return unknown;
  try {
    const ids = visiblePinIds(
      await api<unknown>(`/api/v1/communities/${scope.communityId}/pins/${scope.postId}`, {
        method: 'PUT',
        ...read,
        noRetry: true,
      }),
      scope.communityId,
    );
    return ids?.includes(scope.postId) ? { ok: true, pinIds: ids } : unknown;
  } catch (error) {
    return failure(error);
  }
}
export async function unpinCommunityPost(scope: PinScope): Promise<Result> {
  if (scope?.pinned !== true || !(await currentPins(scope))) return unknown;
  try {
    await api<void>(`/api/v1/communities/${scope.communityId}/pins/${scope.postId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
