'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { CommentView, ReactionState } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import {
  canonicalCommentBody,
  confirmedCommentCreate,
  validCommentScope,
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
): Promise<ActionResult & { comment?: CommentView }> {
  const scope = { postId, viewerId: expectedViewerId, parentCommentId, body };
  if (!validCommentScope(scope)) return { ok: false, code: 'COMMENT_SCOPE_CHANGED' };
  // This verifies only the current authenticated actor and exact post id. The comment API, not
  // this client, decides whether that actor may reply and whether the parent is visible.
  if (!(await verifyCurrentPostOwner(postId, expectedViewerId)))
    return { ok: false, code: 'COMMENT_SCOPE_CHANGED' };

  let created: CommentView;
  try {
    created = await api<CommentView>(`/api/v1/posts/${postId}/comments`, {
      method: 'POST',
      body: {
        body: canonicalCommentBody(body),
        ...(parentCommentId ? { parentCommentId } : {}),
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

  revalidatePath(`/p/${postId}`);
  return { ok: true, comment: created };
}

/**
 * Deletes a comment.
 *
 * Permitted for the comment's author and for the post's author — their words and their space. Anybody
 * else gets `404` rather than `403`, because confirming the comment exists but belongs to somebody else
 * is itself a disclosure.
 */
export async function deleteComment(postId: string, commentId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/comments/${commentId}`, { method: 'DELETE' });
  } catch (error) {
    return failure(error, 'We could not delete that comment.');
  }

  revalidatePath(`/p/${postId}`);
  return { ok: true };
}

/**
 * Hides a comment on the caller's own post.
 *
 * The commenter is not told and continues to see their own comment. That silence is deliberate: somebody
 * who knows they were hidden escalates, and this control exists to end an interaction rather than start
 * one. So the UI must not promise the commenter was notified.
 */
export async function hideComment(postId: string, commentId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/comments/${commentId}/hide`, { method: 'POST' });
  } catch (error) {
    return failure(error, 'We could not hide that comment.');
  }

  revalidatePath(`/p/${postId}`);
  return { ok: true };
}

/**
 * Pins or unpins a comment on the caller's own post — `PUT /comments/{id}/pin` with `{ pinned }`.
 *
 * One pinned comment per post: pinning another unpins the previous one server-side. Only the post author may pin
 * (anybody else is refused), and a comment still held for review cannot be pinned (`CONFLICT`).
 */
export async function pinComment(
  commentId: string,
  pinned: boolean,
  sort: 'OLDEST' | 'NEWEST' | 'MOST_LIKED' | 'RELEVANT',
  limit: number,
): Promise<ActionResult & { thread?: CommentView[] }> {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (
    typeof commentId !== 'string' ||
    !uuid.test(commentId) ||
    typeof pinned !== 'boolean' ||
    !['OLDEST', 'NEWEST', 'MOST_LIKED', 'RELEVANT'].includes(sort) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    return { ok: false };
  }
  let updated: CommentView;
  try {
    updated = await api<CommentView>(`/api/v1/comments/${commentId}/pin`, {
      method: 'PUT',
      body: { pinned },
    });
  } catch (error) {
    return failure(error, pinned ? 'We could not pin that comment.' : 'We could not unpin it.');
  }

  // Read only the post identified by the successful, authorized write.
  if (typeof updated?.postId !== 'string' || !uuid.test(updated.postId)) return { ok: true };
  try {
    const thread = await api<CommentView[]>(
      `/api/v1/posts/${updated.postId}/comments?limit=${limit}&sort=${sort}`,
    );
    // Use the ordinary viewer-filtered response, including any other unpinned root.
    return { ok: true, thread };
  } catch {
    // The write already landed. Refresh instead of submitting it again.
    return { ok: true };
  }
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
): Promise<ActionResult & { body?: string }> {
  let thread: CommentView[];
  try {
    thread = await api<CommentView[]>(
      `/api/v1/posts/${postId}/comments?limit=${limit}&sort=${encodeURIComponent(sort)}&showMuted=true`,
    );
  } catch (error) {
    return failure(error, 'We could not show that comment.');
  }
  const body = findComment(thread, commentId)?.body;
  if (typeof body !== 'string') {
    // Deleted or hidden since the page rendered, or moved off this page by the sort.
    return { ok: false, code: 'NOT_FOUND' };
  }
  return { ok: true, body };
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
export async function approveComment(postId: string, commentId: string): Promise<ActionResult> {
  try {
    await api<CommentView>(`/api/v1/comments/${commentId}/approve`, { method: 'POST' });
  } catch (error) {
    return failure(error, 'We could not approve that comment.');
  }

  revalidatePath(`/p/${postId}`);
  return { ok: true };
}

/**
 * Reacts to a comment, or clears the reaction.
 *
 * `PUT` is idempotent server-side — reacting twice with the same type is a `200`, not a conflict — which
 * is what makes an optimistic client safe here: a retry on a flaky connection cannot double-count.
 *
 * @param reactionType a key from `GET /meta/reaction-types`; `undefined` removes the reaction
 */
export async function reactToComment(
  postId: string,
  commentId: string,
  reactionType?: string,
): Promise<ActionResult> {
  try {
    if (reactionType) {
      await api<ReactionState>(`/api/v1/reactions/COMMENT/${commentId}`, {
        method: 'PUT',
        body: { reactionType },
      });
    } else {
      await api<ReactionState>(`/api/v1/reactions/COMMENT/${commentId}`, { method: 'DELETE' });
    }
  } catch (error) {
    return failure(error, 'That did not register.');
  }

  revalidatePath(`/p/${postId}`);
  return { ok: true };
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
