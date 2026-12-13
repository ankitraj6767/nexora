'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { PostView } from '@/lib/types';
import { SCHEDULE_FORBIDDEN } from '../schedule-copy';

/**
 * Scheduled-post actions: move, publish now, delete.
 *
 * Moving and publishing need `posts:schedule:write:own`, which creator and business accounts hold. Listing
 * and deleting do not — an account that has since lost the creator role must still be able to see and
 * remove what is queued under its name — so a `403` here is specifically "this account can no longer
 * schedule", and the copy says that and what still works.
 *
 * A `404` is a neutral scheduled-action refusal, not proof that the item was published or cancelled.
 * Cancellation recovery uses a separately requested, read-only owner view.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ScheduleActionResult {
  error?: string;
  success?: string;
  /** The field-level message for the time input, e.g. "Schedule at least 5 minutes ahead". */
  timeError?: string;
  post?: PostView;
  /** The exact cancellation outcome was not confirmed; offer a separate read-only check. */
  checkStatus?: true;
}

function describe(error: unknown): ScheduleActionResult {
  if (error instanceof ApiError) {
    if (error.isForbidden) {
      // `ErrorCode.FORBIDDEN` with no server sentence of its own is the permission check; anything else is
      // a rule the server stated (a posting restriction), and its words are the useful ones.
      return { error: error.code === 'FORBIDDEN' ? SCHEDULE_FORBIDDEN : error.message };
    }
    if (error.status === 404) {
      return {
        error:
          'This post is no longer scheduled — it may already have been published or deleted. Refresh to see where it is.',
      };
    }
    const timeError = error.fieldErrors.find((detail) => detail.field === 'scheduledFor')?.message;
    return { error: error.readable, timeError };
  }
  return { error: 'We could not reach the API. Try again.' };
}

function refresh() {
  revalidatePath('/content/scheduled');
  revalidatePath('/content');
}

/** @param scheduledFor an ISO instant, converted in the browser from its local time. */
export async function reschedulePost(
  postId: string,
  scheduledFor: string,
): Promise<ScheduleActionResult> {
  if (!UUID.test(postId)) {
    return { error: 'That is not a post.' };
  }
  const when = new Date(scheduledFor);
  if (Number.isNaN(when.getTime())) {
    return { error: 'Choose a date and time.', timeError: 'Choose a date and time.' };
  }
  let post: PostView;
  try {
    post = await api<PostView>(`/api/v1/posts/${encodeURIComponent(postId)}/schedule`, {
      method: 'PATCH',
      body: { scheduledFor: when.toISOString() },
    });
  } catch (error) {
    return describe(error);
  }
  refresh();
  return { post, success: 'Moved.' };
}

export async function publishNow(postId: string): Promise<ScheduleActionResult> {
  if (!UUID.test(postId)) {
    return { error: 'That is not a post.' };
  }
  let post: PostView;
  try {
    post = await api<PostView>(`/api/v1/posts/${encodeURIComponent(postId)}/publish-now`, {
      method: 'POST',
    });
  } catch (error) {
    return describe(error);
  }
  refresh();
  return { post, success: 'Published. It is live now, dated now.' };
}

export async function deleteScheduled(postId: string): Promise<ScheduleActionResult> {
  if (!UUID.test(postId)) {
    return { error: 'That is not a post.' };
  }
  try {
    await api<void>(`/api/v1/posts/${encodeURIComponent(postId)}/schedule`, {
      method: 'DELETE',
      expectedStatus: 204,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404) {
        return {
          error: 'This post is no longer available as a scheduled post.',
          checkStatus: true,
        };
      }
      if (
        error.status === 408 ||
        error.status >= 500 ||
        (error.status >= 200 && error.status < 300)
      ) {
        return {
          error: 'We could not confirm that the scheduled post was cancelled.',
          checkStatus: true,
        };
      }
      return { error: error.readable };
    }
    return {
      error: 'We could not confirm that the scheduled post was cancelled.',
      checkStatus: true,
    };
  }
  refresh();
  return { success: 'Deleted. It will not be published.' };
}
