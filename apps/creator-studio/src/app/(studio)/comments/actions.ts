'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import { isUuid } from '../content/post-receipt';
import type { CommentControls, PrivacyLevel } from '@/lib/types';

/**
 * Comment moderation from the studio: approve, hide, pin, delete, restrict — each a thin call to the existing
 * route, which re-checks on every request that the caller wrote the post. Nothing here decides who may act; a
 * crafted form for somebody else's comment gets the server's `404` back as an error sentence.
 */

export interface ModerationState {
  error?: string;
  done?: string;
  check?: true;
}
const LEVELS: readonly PrivacyLevel[] = [
  'EVERYONE',
  'FOLLOWERS',
  'FRIENDS',
  'FRIENDS_OF_FRIENDS',
  'CLOSE_FRIENDS',
  'NO_ONE',
];
const uncertain: ModerationState = {
  error:
    'The requested change could not be confirmed. Refresh to check the current state before trying again.',
  check: true,
};
function failure(error: unknown): ModerationState {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return { error: error.readable };
  return uncertain;
}
function exactComment(raw: unknown, commentId: string, postId: string, pinned?: boolean): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const value = raw as Record<string, unknown>;
  return (
    value.id === commentId &&
    value.postId === postId &&
    value.state === 'PUBLISHED' &&
    value.canModerate === true &&
    (pinned === undefined || value.pinned === pinned)
  );
}
export async function approveComment(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const commentId = formString(formData, 'commentId'),
    postId = formString(formData, 'postId');
  if (!isUuid(commentId) || !isUuid(postId)) return { error: 'Nothing to approve.' };
  try {
    const raw = await api<unknown>(`/api/v1/comments/${commentId}/approve`, {
      method: 'POST',
      expectedStatus: 200,
    });
    return exactComment(raw, commentId, postId) ? { done: 'Approved' } : uncertain;
  } catch (error) {
    return failure(error);
  }
}
async function noContent(
  id: string,
  path: string,
  method: 'POST' | 'DELETE',
  done: string,
): Promise<ModerationState> {
  if (!isUuid(id)) return { error: 'The requested item could not be identified.' };
  try {
    await api<void>(path, { method, expectedStatus: 204 });
    return { done };
  } catch (error) {
    return failure(error);
  }
}
export async function deleteComment(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const id = formString(formData, 'commentId');
  return noContent(id, `/api/v1/comments/${id}`, 'DELETE', 'Deleted');
}
export async function hideComment(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const id = formString(formData, 'commentId');
  return noContent(id, `/api/v1/comments/${id}/hide`, 'POST', 'Hidden');
}
export async function setCommentPinned(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const id = formString(formData, 'commentId'),
    postId = formString(formData, 'postId'),
    direction = formString(formData, 'pinned');
  if (!isUuid(id) || !isUuid(postId) || !['true', 'false'].includes(direction))
    return { error: 'That pin change could not be identified.' };
  const pinned = direction === 'true';
  try {
    const raw = await api<unknown>(`/api/v1/comments/${id}/pin`, {
      method: 'PUT',
      body: { pinned },
      expectedStatus: 200,
    });
    return exactComment(raw, id, postId, pinned)
      ? { done: pinned ? 'Pinned' : 'Unpinned' }
      : uncertain;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409)
      return {
        error: 'Only a published comment can be pinned. Refresh to check its state.',
        check: true,
      };
    return failure(error);
  }
}
export async function restrictAccount(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const id = formString(formData, 'userId');
  return noContent(id, `/api/v1/graph/restrictions/${id}`, 'POST', 'Restricted');
}
export async function unrestrictAccount(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const id = formString(formData, 'userId');
  return noContent(id, `/api/v1/graph/restrictions/${id}`, 'DELETE', 'Restriction removed');
}

export interface ControlsState {
  error?: string;
  saved?: CommentControls;
}

/**
 * `PATCH /comments/controls`. The keyword list replaces the stored one whole, one keyword per line; the server
 * lower-cases, de-duplicates and caps it, and its answer is what the form shows afterwards.
 */
export async function updateCommentControls(
  _previous: ControlsState,
  formData: FormData,
): Promise<ControlsState> {
  const who = formString(formData, 'whoCanComment');
  const hold = formString(formData, 'holdForReviewFrom');
  if (
    !(LEVELS as readonly string[]).includes(who) ||
    !(LEVELS as readonly string[]).includes(hold)
  ) {
    return { error: 'Choose an option for both settings.' };
  }
  const blockedKeywords = formString(formData, 'blockedKeywords')
    .split('\n')
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword.length > 0);
  try {
    const saved = await api<CommentControls>('/api/v1/comments/controls', {
      method: 'PATCH',
      body: { whoCanComment: who, holdForReviewFrom: hold, blockedKeywords },
    });
    revalidatePath('/comments');
    return { saved };
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.readable };
    }
    return { error: 'We could not save your comment settings. Try again.' };
  }
}
