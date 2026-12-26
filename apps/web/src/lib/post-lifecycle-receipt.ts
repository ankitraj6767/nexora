import type { PostView } from './types';
import { confirmedOwnPostAuthor } from './post-edit-receipt';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function confirmedArchiveReceipt(
  post: PostView | null | undefined,
  postId: string,
  viewerId: string,
  archived: boolean,
  expectedPageId?: string,
): post is PostView {
  if (
    !UUID.test(postId) ||
    (expectedPageId !== undefined && !UUID.test(expectedPageId)) ||
    post?.id !== postId ||
    !confirmedOwnPostAuthor(post, viewerId, expectedPageId)
  )
    return false;
  if (!archived) return post.archivedAt == null && post.communityRemoval == null;
  return (
    typeof post.archivedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(post.archivedAt) &&
    Number.isFinite(Date.parse(post.archivedAt))
  );
}
