'use server';

import { api, ApiError } from '@/lib/api';
import type { MediaView, PostView } from '@/lib/types';
import { confirmedOwnPostAuthor } from '@/lib/post-edit-receipt';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import {
  confirmedImageDescription,
  postImageAttachment,
  type ImageDescriptionScope,
} from '@/lib/post-image-description';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const readOptions = { expectedStatus: 200, rejectRedirect: true } as const;
type Receipt = { ok: true; description: string } | { ok: false; error?: string };

/** The media route is owner-only, but its authorization alone does not establish post association.
 * Resolve the exact current authored published post and the caller's own attached image before updating.
 * Compare the current value to the submitted base so stale drafts can be reviewed. This is not an
 * atomic same-field version check; the backend retains its own authorization and last-write semantics.
 */
export async function savePublishedImageDescription(
  scope: ImageDescriptionScope,
  draft: string,
): Promise<Receipt> {
  if (
    !scope ||
    typeof scope.postId !== 'string' ||
    !UUID.test(scope.postId) ||
    typeof scope.viewerId !== 'string' ||
    !UUID.test(scope.viewerId) ||
    typeof scope.assetId !== 'string' ||
    !UUID.test(scope.assetId) ||
    (scope.authorPageId !== undefined &&
      (typeof scope.authorPageId !== 'string' || !UUID.test(scope.authorPageId))) ||
    typeof scope.base !== 'string' ||
    typeof draft !== 'string' ||
    [...draft.trim()].length > 1000 ||
    draft.trim() === scope.base
  )
    return { ok: false };
  if (!(await verifyCurrentPostOwner(scope.postId, scope.viewerId))) return { ok: false };
  const path = `/api/v1/media/${scope.assetId}`;
  try {
    const post = await api<PostView>(`/api/v1/posts/${scope.postId}`, readOptions);
    if (
      post?.id !== scope.postId ||
      !confirmedOwnPostAuthor(post, scope.viewerId, scope.authorPageId) ||
      post.state !== 'PUBLISHED' ||
      post.communityRemoval ||
      !postImageAttachment(post.media, scope.assetId, scope.base)
    )
      return { ok: false };
    const own = await api<MediaView>(path, readOptions);
    if (!confirmedImageDescription(own, scope.assetId, scope.base)) return { ok: false };
  } catch {
    return { ok: false };
  }
  try {
    const description = draft.trim();
    const media = await api<MediaView>(`/api/v1/media/${scope.assetId}/alt-text`, {
      method: 'PATCH',
      body: { altText: description },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    return confirmedImageDescription(media, scope.assetId, description)
      ? { ok: true, description }
      : { ok: false };
  } catch (error) {
    // A rejected or unconfirmed write stays in review, never silently retries.
    return error instanceof ApiError && error.status === 422
      ? { ok: false, error: error.fieldMessage('altText') ?? error.message }
      : { ok: false };
  }
}
