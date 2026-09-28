'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import type { Audience, PostView } from '@/lib/types';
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
}

export async function createPost(
  _previous: ComposerState,
  formData: FormData,
): Promise<ComposerState> {
  const body = formString(formData, 'body');
  const audienceRaw = formString(formData, 'audience');
  const audience = (AUDIENCES as readonly string[]).includes(audienceRaw)
    ? (audienceRaw as Audience)
    : 'PUBLIC';

  /*
   * Which identity is publishing. Empty means the account itself.
   *
   * Not validated against the caller's pages here, deliberately. The server decides — it holds the role
   * model, and a check here would be a second copy of it that can only ever be more permissive. What this
   * does do is send the field only when it is set, because `authorPageId: ''` is not the same request as
   * omitting it.
   */
  const authorPageId = formString(formData, 'authorPageId');

  /*
   * When to publish, as an ISO instant the composer converted from the browser's local time. Empty means
   * now. Sent only for a personal post: the server refuses to schedule a page post (`NOT_SCHEDULABLE`), and
   * the composer does not offer it there, so a value arriving alongside a page id is a crafted request.
   */
  const scheduledRaw = formString(formData, 'scheduledFor');
  let scheduledFor: string | undefined;
  if (scheduledRaw) {
    const when = new Date(scheduledRaw);
    if (Number.isNaN(when.getTime())) {
      return { error: 'Choose a date and time.', scheduleError: 'Choose a date and time.' };
    }
    if (authorPageId) {
      return { error: 'Posts from a page can’t be scheduled yet.' };
    }
    scheduledFor = when.toISOString();
  }

  if (!body) {
    // The API allows a media-only post, but the studio composer is text-only for now, so an empty
    // body here is a user error rather than a valid post.
    return { error: 'Write something to post.' };
  }

  let created: PostView;
  try {
    created = await api<PostView>('/api/v1/posts', {
      method: 'POST',
      body: authorPageId
        ? // A page post is always PUBLIC and the server refuses anything else rather than reconciling it,
          // so the audience is not sent at all here. Sending the composer's selected audience would turn
          // "post as my page" into a validation error whenever the selector happened to be on Followers.
          { body, authorPageId }
        : { body, audience, ...(scheduledFor ? { scheduledFor } : {}) },
    });
  } catch (error) {
    if (error instanceof ApiError) {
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
    return { error: 'We could not reach the API. Try again.' };
  }

  // The list on this screen is a server component; revalidate so the new post appears without a
  // client-side refetch.
  revalidatePath('/content');
  if (created.state === 'SCHEDULED') {
    revalidatePath('/content/scheduled');
    return { createdId: created.id, scheduledFor: created.scheduledFor ?? scheduledFor };
  }
  return { createdId: created.id };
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
