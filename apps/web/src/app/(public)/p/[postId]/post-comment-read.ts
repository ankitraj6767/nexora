import { api, ApiError } from '@/lib/api';
import type { CommentView } from '@/lib/types';

/** The backend's orders; OLDEST is the canonical default query. */
export const COMMENT_SORTS = ['OLDEST', 'NEWEST', 'MOST_LIKED', 'RELEVANT'] as const;

export function postCommentSelection(postId: string, requestedSort: unknown) {
  const sort = COMMENT_SORTS.find((candidate) => candidate === requestedSort) ?? 'OLDEST';
  const retryHref = sort === 'OLDEST' ? `/p/${postId}` : `/p/${postId}?sort=${sort}`;
  return { sort, retryHref };
}

/** A signed-in author's failed queue read is unavailable, not an empty queue. */
export async function readHeldComments(
  postId: string,
  isOwn: boolean,
  signedIn: boolean,
): Promise<CommentView[] | null> {
  if (!isOwn || !signedIn) {
    return [];
  }

  try {
    return await api<CommentView[]>(`/api/v1/posts/${postId}/comments/held`);
  } catch (error) {
    // The exact backend denial/absence remains silent, including a permission change since the post read.
    return error instanceof ApiError && [401, 403, 404].includes(error.status) ? [] : null;
  }
}
