import type { CommentView } from './types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type CommentCreateScope = {
  postId: string;
  viewerId: string;
  parentCommentId?: string;
  body: string;
};

/** Mirror the API's normalizing write after the web client has trimmed its input. */
export function canonicalCommentBody(body: string): string {
  return body.trim().replace(/\n{3,}/g, '\n\n');
}
export function validCommentScope(scope: CommentCreateScope): boolean {
  return (
    typeof scope.postId === 'string' &&
    UUID.test(scope.postId) &&
    typeof scope.viewerId === 'string' &&
    UUID.test(scope.viewerId) &&
    (scope.parentCommentId === undefined ||
      (typeof scope.parentCommentId === 'string' && UUID.test(scope.parentCommentId))) &&
    typeof scope.body === 'string' &&
    canonicalCommentBody(scope.body) !== '' &&
    Array.from(canonicalCommentBody(scope.body)).length <= 2000
  );
}

/** A held-for-review author receipt is as real as publication. The API deliberately projects a
 * silently held/restricted comment as PUBLISHED; never infer or expose a restriction from this value.
 */
export function confirmedCommentCreate(
  comment: CommentView | null | undefined,
  scope: CommentCreateScope,
): comment is CommentView {
  return (
    validCommentScope(scope) &&
    typeof comment?.id === 'string' &&
    UUID.test(comment.id) &&
    comment.postId === scope.postId &&
    comment.authorId === scope.viewerId &&
    comment.isOwn === true &&
    typeof comment.authorHandle === 'string' &&
    typeof comment.authorDisplayName === 'string' &&
    Number.isSafeInteger(comment.reactionCount) &&
    comment.reactionCount >= 0 &&
    Number.isSafeInteger(comment.replyCount) &&
    comment.replyCount >= 0 &&
    typeof comment.canReply === 'boolean' &&
    typeof comment.canModerate === 'boolean' &&
    comment.pinned === false &&
    comment.collapsed !== true &&
    comment.editedAt == null &&
    (comment.parentCommentId ?? undefined) === scope.parentCommentId &&
    Number.isInteger(comment.depth) &&
    (scope.parentCommentId ? comment.depth > 0 : comment.depth === 0) &&
    comment.body === canonicalCommentBody(scope.body) &&
    ((comment.state === 'PUBLISHED' && comment.pendingReview === false) ||
      (comment.state === 'HELD' && comment.pendingReview === true)) &&
    typeof comment.createdAt === 'string' &&
    Number.isFinite(Date.parse(comment.createdAt))
  );
}
