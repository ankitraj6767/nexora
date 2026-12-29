'use server';

import { commentCursor, commentPagePath, readCommentCursor } from './comment-cursor';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { CommentView, MediaView, ReactionState } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import { readyCommentGif } from './comment-gif-actions';
import {
  canonicalCommentBody,
  confirmedCommentCreate,
  exactCommentGif,
  validCommentScope,
  validCommentTarget,
  confirmedCommentReaction,
  confirmedCommentApproval,
  confirmedCommentPin,
  confirmedCommentEdit,
  validCommentEdit,
  type CommentEditScope,
} from '@/lib/comment-receipt';

/**
 * Comment mutations.
 *
 * Each action returns a result object rather than throwing. Most revalidate the post route; pinning
 * instead returns an authoritative page of the same thread in its current order.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/**
 * Posts a comment or a reply.
 *
 * <h2>A held comment is a success, not an error</h2>
 * When the post author's controls hold a comment for review the server returns `201` with
 * `pendingReview: true`. The comment exists and its author can see it. Reporting that as a failure would
 * be a lie, and quietly hiding it from its own author would be shadow banning — so the created view is
 * handed back and the caller labels it.
 *
 * @param parentCommentId omitted for a top-level comment
 */
export async function createComment(
  postId: string,
  body: string,
  parentCommentId: string | undefined,
  expectedViewerId: string,
  gifMediaId?: string,
): Promise<ActionResult & { comment?: CommentView }> {
  const scope = { postId, viewerId: expectedViewerId, parentCommentId, body, gifMediaId };
  if (!validCommentScope(scope)) return { ok: false, code: 'COMMENT_SCOPE_CHANGED' };
  // This verifies only the current authenticated actor and exact post id. The comment API, not
  // this client, decides whether that actor may reply and whether the parent is visible.
  if (!(await verifyCurrentPostOwner(postId, expectedViewerId)))
    return { ok: false, code: 'COMMENT_SCOPE_CHANGED' };

  if (gifMediaId && !(await readyCommentGif(postId, expectedViewerId, gifMediaId)))
    return { ok: false, code: 'COMMENT_GIF_UNAVAILABLE' };

  let created: CommentView;
  try {
    created = await api<CommentView>(`/api/v1/posts/${postId}/comments`, {
      method: 'POST',
      body: {
        body: canonicalCommentBody(body),
        ...(parentCommentId ? { parentCommentId } : {}),
        ...(gifMediaId ? { gifMediaId } : {}),
      },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!confirmedCommentCreate(created, scope))
      return { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 408, 409].includes(error.status)
    )
      return failure(error, 'We could not post that comment.');
    return { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' };
  }

  // A GIF receipt is followed by a separate current scoped thread read. Coupling it to a
  // second Flight render can lose the confirmed result while the draft is already committed.
  if (!gifMediaId) revalidatePath(`/p/${postId}`);
  return { ok: true, comment: created };
}

const COMMENT_UNKNOWN = { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' } as const;
const COMMENT_SCOPE = { ok: false, code: 'COMMENT_SCOPE_CHANGED' } as const;
async function currentCommentViewer(postId: string, commentId: string, viewerId: string) {
  return (
    validCommentTarget(postId, commentId, viewerId) &&
    (await verifyCurrentPostOwner(postId, viewerId))
  );
}
function commentWriteFailure(error: unknown, fallback: string): ActionResult {
  return error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 404, 408, 409].includes(error.status)
    ? failure(error, fallback)
    : COMMENT_UNKNOWN;
}

/** The API resolves the exact comment id and its real post through current author/post-author
 * authorization. The post id here is the caller's current rendered thread, used for the readback.
 */
export async function deleteComment(
  postId: string,
  commentId: string,
  viewerId: string,
): Promise<ActionResult> {
  if (!(await currentCommentViewer(postId, commentId, viewerId))) return COMMENT_SCOPE;
  try {
    await api<void>(`/api/v1/comments/${commentId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    revalidatePath(`/p/${postId}`);
    return { ok: true };
  } catch (error) {
    return commentWriteFailure(error, 'We could not delete that comment.');
  }
}

/** Hiding is silent: never disclose the target's moderation history or promise a notification. */
export async function hideComment(
  postId: string,
  commentId: string,
  viewerId: string,
): Promise<ActionResult> {
  if (!(await currentCommentViewer(postId, commentId, viewerId))) return COMMENT_SCOPE;
  try {
    await api<void>(`/api/v1/comments/${commentId}/hide`, {
      method: 'POST',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    revalidatePath(`/p/${postId}`);
    return { ok: true };
  } catch (error) {
    return commentWriteFailure(error, 'We could not hide that comment.');
  }
}

/**
 * Pins or unpins a comment on the caller's own post — `PUT /comments/{id}/pin` with `{ pinned }`.
 *
 * One pinned comment per post: pinning another unpins the previous one server-side. Only the post author may pin
 * (anybody else is refused), and a comment still held for review cannot be pinned (`CONFLICT`).
 */
export async function pinComment(
  postId: string,
  commentId: string,
  pinned: boolean,
  sort: 'OLDEST' | 'NEWEST' | 'MOST_LIKED' | 'RELEVANT',
  limit: number,
  viewerId: string,
  originCursor?: string,
): Promise<ActionResult & { thread?: CommentView[]; nextCursor?: string }> {
  if (
    typeof pinned !== 'boolean' ||
    !['OLDEST', 'NEWEST', 'MOST_LIKED', 'RELEVANT'].includes(sort) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (originCursor !== undefined && !commentCursor(originCursor)) ||
    !(await currentCommentViewer(postId, commentId, viewerId))
  )
    return COMMENT_SCOPE;
  const threadPath = commentPagePath(postId, sort, limit);
  // The only pin affordance is an authorized visible root of this exact current thread.
  try {
    let beforeCursor: string | undefined;
    const before = await api<CommentView[]>(commentPagePath(postId, sort, limit, originCursor), {
      expectedStatus: 200,
      rejectRedirect: true,
      onHeaders: (headers) => {
        beforeCursor = readCommentCursor(headers, originCursor);
      },
    });
    const target =
      Array.isArray(before) && before.every((row) => samePostRow(row, postId))
        ? before.find((row) => row?.id === commentId)
        : undefined;
    if (
      target?.postId !== postId ||
      target.depth !== 0 ||
      target.canModerate !== true ||
      target.state !== 'PUBLISHED' ||
      target.pendingReview !== false ||
      typeof target.pinned !== 'boolean'
    )
      return COMMENT_SCOPE;
    if (target.pinned === pinned)
      return originCursor || (pinned && before[0]?.id !== commentId)
        ? { ok: true }
        : { ok: true, thread: before, ...(beforeCursor ? { nextCursor: beforeCursor } : {}) };
  } catch {
    return COMMENT_SCOPE;
  }

  let updated: CommentView;
  try {
    updated = await api<CommentView>(`/api/v1/comments/${commentId}/pin`, {
      method: 'PUT',
      body: { pinned },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!confirmedCommentPin(updated, postId, commentId, pinned)) return COMMENT_UNKNOWN;
  } catch (error) {
    return commentWriteFailure(
      error,
      pinned ? 'We could not pin that comment.' : 'We could not unpin it.',
    );
  }

  try {
    let nextCursor: string | undefined;
    const thread = await api<CommentView[]>(threadPath, {
      expectedStatus: 200,
      rejectRedirect: true,
      onHeaders: (headers) => {
        nextCursor = readCommentCursor(headers);
      },
    });
    if (!Array.isArray(thread) || !thread.every((row) => samePostRow(row, postId)))
      return { ok: true };
    const target = findComment(thread, commentId);
    if (
      (pinned && (thread[0]?.id !== commentId || target?.pinned !== true)) ||
      (!pinned && target && target.pinned !== false)
    )
      return { ok: true };
    return { ok: true, thread, ...(nextCursor ? { nextCursor } : {}) };
  } catch {
    // Exact write was confirmed, but fresh read failed. Refresh instead of replaying.
    return { ok: true };
  }
}

function samePostRow(row: CommentView, postId: string): boolean {
  return (
    !!row &&
    row.postId === postId &&
    typeof row.id === 'string' &&
    (row.replies === undefined ||
      (Array.isArray(row.replies) && row.replies.every((child) => samePostRow(child, postId))))
  );
}

/**
 * The body of one comment collapsed by the viewer's muted words.
 *
 * Refetches the same page of the thread with `?showMuted=true` — the server withholds a collapsed body unless it
 * is asked for — and returns just the one the viewer chose to see, so revealing one comment does not reveal every
 * other muted one on the page.
 */
export async function revealMutedComment(
  postId: string,
  commentId: string,
  sort: string,
  limit: number,
  viewerId: string,
  originCursor?: string,
): Promise<ActionResult & { body?: string; gif?: MediaView; gifUnavailable?: true }> {
  if (
    !['OLDEST', 'NEWEST', 'MOST_LIKED', 'RELEVANT'].includes(sort) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (originCursor !== undefined && !commentCursor(originCursor)) ||
    !(await currentCommentViewer(postId, commentId, viewerId))
  )
    return COMMENT_SCOPE;
  let thread: CommentView[];
  try {
    thread = await api<CommentView[]>(commentPagePath(postId, sort, limit, originCursor, true), {
      expectedStatus: 200,
      rejectRedirect: true,
    });
  } catch (error) {
    return failure(error, 'We could not show that comment.');
  }
  const match =
    Array.isArray(thread) && thread.every((row) => samePostRow(row, postId))
      ? findComment(thread, commentId)
      : undefined;
  const body = match?.postId === postId ? match.body : undefined;
  if (typeof body !== 'string') {
    // Deleted or hidden since the page rendered, or moved off this page by the sort.
    return { ok: false, code: 'NOT_FOUND' };
  }
  return {
    ok: true,
    body,
    ...(match?.gifUnavailable === true
      ? { gifUnavailable: true as const }
      : match?.gif && exactCommentGif(match.gif, match.gif.id)
        ? { gif: match.gif }
        : {}),
  };
}

function findComment(comments: CommentView[], id: string): CommentView | undefined {
  for (const comment of comments) {
    if (comment.id === id) {
      return comment;
    }
    const nested = findComment(comment.replies ?? [], id);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}

/** Approves a held comment. Post author only. */
export async function approveComment(
  postId: string,
  commentId: string,
  viewerId: string,
): Promise<ActionResult> {
  if (!(await currentCommentViewer(postId, commentId, viewerId))) return COMMENT_SCOPE;
  try {
    const updated = await api<CommentView>(`/api/v1/comments/${commentId}/approve`, {
      method: 'POST',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!confirmedCommentApproval(updated, postId, commentId)) return COMMENT_UNKNOWN;
    revalidatePath(`/p/${postId}`);
    return { ok: true };
  } catch (error) {
    return commentWriteFailure(error, 'We could not approve that comment.');
  }
}

/** Reactions use the exact own aggregate receipt, never optimistic arithmetic or automatic replay. */
export async function reactToComment(
  postId: string,
  commentId: string,
  reactionType: string | undefined,
  viewerId: string,
): Promise<ActionResult & { state?: ReactionState }> {
  if (
    (reactionType !== undefined &&
      (typeof reactionType !== 'string' || !/^[A-Z_]{1,24}$/.test(reactionType))) ||
    !(await currentCommentViewer(postId, commentId, viewerId))
  )
    return COMMENT_SCOPE;
  try {
    const state = await api<ReactionState>(`/api/v1/reactions/COMMENT/${commentId}`, {
      method: reactionType === undefined ? 'DELETE' : 'PUT',
      ...(reactionType === undefined ? {} : { body: { reactionType } }),
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!confirmedCommentReaction(state, reactionType)) return COMMENT_UNKNOWN;
    revalidatePath(`/p/${postId}`);
    return { ok: true, state };
  } catch (error) {
    return commentWriteFailure(error, 'That did not register.');
  }
}

/**
 * Author-only edit. The API enforces the current window, target visibility and text re-screening.
 * The expected earlier revision is used to validate the exact receipt; it is not an atomic
 * same-field compare-and-set because the native contract does not expose that capability.
 */
export async function editComment(
  scope: CommentEditScope,
  body: string,
): Promise<ActionResult & { comment?: CommentView }> {
  if (
    !validCommentEdit(scope, body) ||
    !(await currentCommentViewer(scope.postId, scope.commentId, scope.viewerId))
  )
    return COMMENT_SCOPE;
  try {
    const updated = await api<CommentView>(`/api/v1/comments/${scope.commentId}`, {
      method: 'PATCH',
      body: { body: canonicalCommentBody(body) },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!confirmedCommentEdit(updated, scope, body)) return COMMENT_UNKNOWN;
    // This is already an exact committed author receipt. Let the current row reconcile only those
    // fields locally; a competing Flight revalidation can lose the result or replace the active draft.
    // Subsequent thread reads are no-store, and genuinely uncertain writes remain review-only.
    return { ok: true, comment: updated };
  } catch (error) {
    return commentWriteFailure(error, 'We could not edit that comment.');
  }
}

/**
 * Deletes the viewer's own post.
 *
 * Lives here rather than in the feed actions because the post page is the only surface that offers it —
 * a delete control in a scrolling feed is a mis-tap waiting to happen. No revalidation: the caller
 * navigates away, and revalidating a route that is about to 404 is pointless work.
 */
export async function deletePost(postId: string, viewerId: string): Promise<ActionResult> {
  if (!(await verifyCurrentPostOwner(postId, viewerId)))
    return { ok: false, code: 'POST_LIFECYCLE_SCOPE_CHANGED' };
  try {
    await api<void>(`/api/v1/posts/${postId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 404, 408, 409].includes(error.status)
    )
      return failure(error, 'We could not delete that post.');
    return { ok: false, code: 'POST_LIFECYCLE_UNCONFIRMED' };
  }
}
