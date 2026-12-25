'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import type { Audience } from '@/lib/types';
import { checkedPostReceipt, isUuid, ownAuthorId, type ExpectedPost } from './post-receipt';
import { SCHEDULE_FORBIDDEN } from './schedule-copy';

/**
 * Composer and content-management actions.
 *
 * These are the studio's only write paths, so they are the narrowest possible. The composer sends
 * plain text and an audience; the server extracts mentions, hashtags and links into offset spans, so
 * this must not send markup and must not expect any back.
 */

const AUDIENCES: readonly Audience[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
];

export interface ComposerState {
  error?: string;
  /** The server's message for the schedule time specifically, shown under the time input. */
  scheduleError?: string;
  /** Set on success so the client can clear the textarea and show confirmation. */
  createdId?: string;
  /** Set when the post was scheduled rather than published: the instant it will publish. */
  scheduledFor?: string;
  /** A write could have committed. Keep the draft and require manual readback before retrying. */
  unconfirmed?: true;
}

const POST_UNCONFIRMED =
  'We could not confirm this post with the requested settings. Check your recent and scheduled posts before trying again. Your draft is still here.';

export async function createPost(
  _previous: ComposerState,
  formData: FormData,
): Promise<ComposerState> {
  // A prior uncertain response is not permission to submit another write automatically.
  if (_previous.unconfirmed && formString(formData, 'retryAfterReadback') !== 'yes') {
    return _previous;
  }
  const body = formString(formData, 'body');
  const audienceRaw = formString(formData, 'audience');
  const authorPageId = formString(formData, 'authorPageId');
  const identity = formString(formData, 'publicationIdentity');
  const intent = formString(formData, 'publicationIntent');

  // The UI declares which identity it displayed. Never turn a missing page selection into a personal
  // post, or turn a missing personal audience into public. The server still authorizes page publishing.
  if (
    (identity !== 'personal' && identity !== 'page') ||
    (identity === 'personal' && authorPageId) ||
    (identity === 'page' && !isUuid(authorPageId))
  ) {
    return {
      error: 'Choose who is publishing. Reload the composer if the selection is unavailable.',
    };
  }
  if (identity === 'personal' && !(AUDIENCES as readonly string[]).includes(audienceRaw)) {
    return { error: 'Choose a valid audience before posting. No new post was attempted.' };
  }
  const audience: Audience = identity === 'page' ? 'PUBLIC' : (audienceRaw as Audience);

  // A missing or invalid scheduled instant must never silently become a post published now.
  const scheduledRaw = formString(formData, 'scheduledFor');
  let scheduledFor: string | undefined;
  if (
    (intent !== 'now' && intent !== 'later') ||
    (intent === 'now' && scheduledRaw) ||
    (intent === 'later' && !scheduledRaw)
  ) {
    return { error: 'Choose whether to publish now or schedule a valid date and time.' };
  }
  if (intent === 'later') {
    const when = new Date(scheduledRaw);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(scheduledRaw) ||
      Number.isNaN(when.getTime())
    ) {
      return { error: 'Choose a date and time.', scheduleError: 'Choose a date and time.' };
    }
    if (identity === 'page') {
      return { error: 'Posts from a page can’t be scheduled yet.' };
    }
    scheduledFor = when.toISOString();
  }

  if (!body) {
    // The API allows a media-only post, but the studio composer is text-only for now, so an empty
    // body here is a user error rather than a valid post.
    return { error: 'Write something to post.' };
  }

  let expected: ExpectedPost;
  if (identity === 'page') {
    expected = { body, audience, authorPageId };
  } else {
    // Use the authenticated profile rather than a client-controlled account identifier to check
    // the create response. A failed identity read has not attempted a post.
    try {
      const authorId = ownAuthorId(await api<unknown>('/api/v1/users/me'));
      if (!authorId)
        return {
          error: 'We could not confirm your publishing identity. Your draft is still here.',
        };
      expected = { body, audience, authorId, ...(scheduledFor ? { scheduledFor } : {}) };
    } catch (error) {
      return {
        error:
          error instanceof ApiError
            ? error.readable
            : 'We could not confirm your publishing identity. Try again.',
      };
    }
  }

  let created: unknown;
  try {
    created = await api<unknown>('/api/v1/posts', {
      method: 'POST',
      body:
        identity === 'page'
          ? // A page post is always PUBLIC and the server refuses anything else rather than reconciling it,
            // so the audience is not sent at all here. Sending the composer's selected audience would turn
            // "post as my page" into a validation error whenever the selector happened to be on Followers.
            { body, authorPageId }
          : { body, audience, ...(scheduledFor ? { scheduledFor } : {}) },
    });
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status === 408 ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300)
    ) {
      return { error: POST_UNCONFIRMED, unconfirmed: true };
    }
    // Plain `FORBIDDEN` on a scheduled create is the scheduling permission; any other 403 (a posting
    // restriction, say) carries its own sentence, which is the more useful one.
    if (scheduledFor && error.isForbidden && error.code === 'FORBIDDEN') {
      return { error: SCHEDULE_FORBIDDEN, scheduleError: SCHEDULE_FORBIDDEN };
    }
    const scheduleError = error.fieldErrors.find(
      (detail) => detail.field === 'scheduledFor',
    )?.message;
    return { error: error.readable, scheduleError };
  }

  const receipt = checkedPostReceipt(created, expected);
  if (!receipt) return { error: POST_UNCONFIRMED, unconfirmed: true };

  // Only an exact receipt clears the draft or refreshes the content list.
  revalidatePath('/content');
  if (receipt.scheduledFor) revalidatePath('/content/scheduled');
  return receipt;
}

export interface DeleteState {
  error?: string;
  deletedId?: string;
}

export async function deletePost(_previous: DeleteState, formData: FormData): Promise<DeleteState> {
  const postId = formString(formData, 'postId');
  if (!postId) {
    return { error: 'Nothing to delete.' };
  }

  try {
    await api<void>(`/api/v1/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  revalidatePath('/content');
  return { deletedId: postId };
}
