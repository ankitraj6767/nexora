import type { CommentView, ReactionState } from './types';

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

export function validCommentTarget(postId: string, commentId: string, viewerId: string): boolean {
  return [postId, commentId, viewerId].every((id) => typeof id === 'string' && UUID.test(id));
}

export function confirmedCommentReaction(
  state: ReactionState | null | undefined,
  requested: string | undefined,
): state is ReactionState {
  return (
    !!state &&
    Number.isSafeInteger(state.total) &&
    state.total >= 0 &&
    !!state.breakdown &&
    typeof state.breakdown === 'object' &&
    !Array.isArray(state.breakdown) &&
    Object.values(state.breakdown).every((n) => Number.isSafeInteger(n) && n > 0) &&
    Object.values(state.breakdown).reduce((sum, n) => sum + n, 0) === state.total &&
    (state.ownReaction ?? null) === (requested ?? null) &&
    (requested === undefined ||
      (Number.isSafeInteger(state.breakdown[requested]) && (state.breakdown[requested] ?? 0) > 0))
  );
}

export function confirmedCommentApproval(
  comment: CommentView | undefined,
  postId: string,
  commentId: string,
): boolean {
  return (
    comment?.id === commentId &&
    comment.postId === postId &&
    comment.canModerate === true &&
    comment.isOwn === false &&
    comment.state === 'PUBLISHED' &&
    comment.pendingReview === false
  );
}

export function confirmedCommentPin(
  comment: CommentView | undefined,
  postId: string,
  commentId: string,
  pinned: boolean,
): boolean {
  return (
    comment?.id === commentId &&
    comment.postId === postId &&
    comment.canModerate === true &&
    comment.depth === 0 &&
    comment.pinned === pinned &&
    (!pinned || (comment.state === 'PUBLISHED' && comment.pendingReview === false))
  );
}
