'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import type { CommentControls, PrivacyLevel } from '@/lib/types';

/**
 * Comment moderation from the studio: approve, hide, pin, delete, restrict — each a thin call to the existing
 * route, which re-checks on every request that the caller wrote the post. Nothing here decides who may act; a
 * crafted form for somebody else's comment gets the server's `404` back as an error sentence.
 */

export interface ModerationState {
  error?: string;
  /** Set on success: what happened, for the live region beside the button. */
  done?: string;
}

const LEVELS: readonly PrivacyLevel[] = [
  'EVERYONE',
  'FOLLOWERS',
  'FRIENDS',
  'FRIENDS_OF_FRIENDS',
  'CLOSE_FRIENDS',
  'NO_ONE',
];

function failure(error: unknown, fallback: string): ModerationState {
  if (error instanceof ApiError) {
    if (error.status === 404) {
      return { error: 'That comment is no longer available.' };
    }
    return { error: error.readable };
  }
  return { error: fallback };
}

/** Revalidates the queue and, when the form says which post, that post's page. */
function refresh(formData: FormData) {
  revalidatePath('/comments');
  const postId = formString(formData, 'postId');
  if (postId) {
    revalidatePath(`/content/${postId}`);
  }
}

export async function approveComment(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const commentId = formString(formData, 'commentId');
  if (!commentId) {
    return { error: 'Nothing to approve.' };
  }
  try {
    await api(`/api/v1/comments/${encodeURIComponent(commentId)}/approve`, { method: 'POST' });
  } catch (error) {
    return failure(error, 'We could not approve that comment. Try again.');
  }
  refresh(formData);
  return { done: 'Approved' };
}

export async function deleteComment(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const commentId = formString(formData, 'commentId');
  if (!commentId) {
    return { error: 'Nothing to delete.' };
  }
  try {
    await api<void>(`/api/v1/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
  } catch (error) {
    return failure(error, 'We could not delete that comment. Try again.');
  }
  refresh(formData);
  return { done: 'Deleted' };
}

export async function hideComment(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const commentId = formString(formData, 'commentId');
  if (!commentId) {
    return { error: 'Nothing to hide.' };
  }
  try {
    await api<void>(`/api/v1/comments/${encodeURIComponent(commentId)}/hide`, { method: 'POST' });
  } catch (error) {
    return failure(error, 'We could not hide that comment. Try again.');
  }
  refresh(formData);
  return { done: 'Hidden' };
}

export async function setCommentPinned(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const commentId = formString(formData, 'commentId');
  const pinned = formString(formData, 'pinned') === 'true';
  if (!commentId) {
    return { error: 'Nothing to pin.' };
  }
  try {
    await api(`/api/v1/comments/${encodeURIComponent(commentId)}/pin`, {
      method: 'PUT',
      body: { pinned },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return { error: 'Only a published comment can be pinned.' };
    }
    return failure(error, 'We could not change the pin. Try again.');
  }
  refresh(formData);
  return { done: pinned ? 'Pinned' : 'Unpinned' };
}

/**
 * Restricts an account: their future comments on your posts are held for you, silently — they are not told.
 * `POST /graph/restrictions/{id}`.
 */
export async function restrictAccount(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const userId = formString(formData, 'userId');
  if (!userId) {
    return { error: 'Nobody to restrict.' };
  }
  try {
    await api<void>(`/api/v1/graph/restrictions/${encodeURIComponent(userId)}`, { method: 'POST' });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.readable };
    }
    return { error: 'We could not restrict that account. Try again.' };
  }
  refresh(formData);
  return { done: 'Restricted' };
}

export async function unrestrictAccount(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const userId = formString(formData, 'userId');
  if (!userId) {
    return { error: 'Nobody to unrestrict.' };
  }
  try {
    await api<void>(`/api/v1/graph/restrictions/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.readable };
    }
    return { error: 'We could not remove that restriction. Try again.' };
  }
  refresh(formData);
  return { done: 'Restriction removed' };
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
