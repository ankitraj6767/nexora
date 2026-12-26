import type { CommentView, MediaView, ReactionState } from './types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type CommentCreateScope = {
  postId: string;
  viewerId: string;
  parentCommentId?: string;
  body: string;
  gifMediaId?: string;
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
    (canonicalCommentBody(scope.body) !== '' || scope.gifMediaId !== undefined) &&
    (scope.gifMediaId === undefined ||
      (typeof scope.gifMediaId === 'string' && UUID.test(scope.gifMediaId))) &&
    Array.from(canonicalCommentBody(scope.body)).length <= 2000
  );
}

/** A GIF attachment is usable only after the API provides its own sanitized animated ORIGINAL. */
export function exactCommentGif(
  media: MediaView | null | undefined,
  id: string,
): media is MediaView {
  return (
    !!media &&
    typeof id === 'string' &&
    UUID.test(id) &&
    media.id === id &&
    media.kind === 'GIF' &&
    media.status === 'READY' &&
    Array.isArray(media.renditions) &&
    media.renditions.some(
      (rendition) =>
        !!rendition &&
        rendition.variant === 'ORIGINAL' &&
        rendition.contentType === 'image/gif' &&
        typeof rendition.url === 'string' &&
        /^https?:\/\//.test(rendition.url) &&
        Number.isFinite(Date.parse(rendition.expiresAt)),
    )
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
    comment.gifUnavailable !== true &&
    (scope.gifMediaId === undefined
      ? comment.gif == null
      : exactCommentGif(comment.gif, scope.gifMediaId)) &&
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

export type CommentEditScope = {
  postId: string;
  commentId: string;
  viewerId: string;
  parentCommentId?: string;
  createdAt: string;
  previousEditedAt?: string;
  previousBody: string;
};

function exactInstant(value: string | undefined): [number, number] | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value ?? '');
  if (!match) return null;
  const second = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(second) || new Date(second).toISOString().slice(0, 19) !== match[1])
    return null;
  return [second, Number((match[2] ?? '').padEnd(9, '0'))];
}
function compareInstant(a: [number, number], b: [number, number]): number {
  return a[0] === b[0] ? a[1] - b[1] : a[0] - b[0];
}

export function canEditOwnComment(
  comment: CommentView,
  viewerId: string | undefined,
  windowSeconds: number | undefined,
  now = Date.now(),
): boolean {
  if (
    !viewerId ||
    !validCommentTarget(comment.postId, comment.id, viewerId) ||
    comment.authorId !== viewerId ||
    comment.isOwn !== true ||
    typeof comment.body !== 'string' ||
    comment.body.trim() === '' ||
    comment.collapsed === true ||
    !(
      (comment.state === 'PUBLISHED' && comment.pendingReview === false) ||
      (comment.state === 'HELD' && comment.pendingReview === true)
    ) ||
    typeof windowSeconds !== 'number' ||
    !Number.isSafeInteger(windowSeconds) ||
    windowSeconds <= 0 ||
    !Number.isSafeInteger(windowSeconds * 1000)
  )
    return false;
  const created = Date.parse(comment.createdAt);
  return (
    Number.isFinite(now) &&
    Number.isFinite(created) &&
    now >= created &&
    now < created + windowSeconds * 1000
  );
}
export function validCommentEdit(scope: CommentEditScope, body: string): boolean {
  return (
    !!scope &&
    validCommentTarget(scope.postId, scope.commentId, scope.viewerId) &&
    (scope.parentCommentId === undefined || UUID.test(scope.parentCommentId)) &&
    !!exactInstant(scope.createdAt) &&
    (scope.previousEditedAt === undefined || !!exactInstant(scope.previousEditedAt)) &&
    typeof scope.previousBody === 'string' &&
    typeof body === 'string' &&
    canonicalCommentBody(body) !== '' &&
    Array.from(canonicalCommentBody(body)).length <= 2000 &&
    canonicalCommentBody(body) !== canonicalCommentBody(scope.previousBody)
  );
}
export function confirmedCommentEdit(
  comment: CommentView | undefined,
  scope: CommentEditScope,
  body: string,
): comment is CommentView {
  if (
    !validCommentEdit(scope, body) ||
    comment?.id !== scope.commentId ||
    comment.postId !== scope.postId ||
    comment.authorId !== scope.viewerId ||
    comment.isOwn !== true ||
    (comment.parentCommentId ?? undefined) !== scope.parentCommentId ||
    comment.createdAt !== scope.createdAt ||
    comment.body !== canonicalCommentBody(body) ||
    comment.collapsed === true ||
    !(
      (comment.state === 'PUBLISHED' && comment.pendingReview === false) ||
      (comment.state === 'HELD' && comment.pendingReview === true)
    )
  )
    return false;
  const changed = exactInstant(comment.editedAt);
  const previous = exactInstant(scope.previousEditedAt ?? scope.createdAt);
  return (
    !!changed &&
    !!previous &&
    (scope.previousEditedAt === undefined
      ? compareInstant(changed, previous) >= 0
      : compareInstant(changed, previous) > 0)
  );
}
