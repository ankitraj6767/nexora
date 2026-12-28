'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../post-receipt';
import {
  absoluteInstant,
  currentOwnedSchedule,
  checkedScheduledMutation,
  type OwnedScheduledPost,
  type ScheduledMutationReceipt,
} from './scheduled-receipt';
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
  receipt?: ScheduledMutationReceipt;
  /** The exact current/outcome state was not confirmed; offer a separate read-only check. */
  checkStatus?: true;
  recoveryKind?: 'move' | 'publish';
  requestedFor?: string;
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

type Preparation = { current: OwnedScheduledPost } | { refusal: ScheduleActionResult };

function uncertain(kind: 'move' | 'publish', requestedFor?: string): ScheduleActionResult {
  return {
    error:
      kind === 'move'
        ? 'We could not confirm the new scheduled time. Check this post’s current status before trying again.'
        : 'We could not confirm publication. Check this post’s current status before trying again.',
    checkStatus: true,
    recoveryKind: kind,
    ...(requestedFor ? { requestedFor } : {}),
  };
}

async function prepare(
  ownerId: string,
  postId: string,
  kind: 'move' | 'publish',
  requestedFor?: string,
): Promise<Preparation> {
  // Reads happen before the mutation: no write is attempted on a failed own-identity check.
  try {
    const authorId = ownAuthorId(
      await api<unknown>('/api/v1/users/me', {
        method: 'GET',
        expectedStatus: 200,
        cache: 'no-store',
      }),
    );
    if (authorId !== ownerId) {
      return {
        refusal: {
          error: 'We could not confirm your publishing identity. No change was attempted.',
        },
      };
    }
    const current = currentOwnedSchedule(
      await api<unknown>(`/api/v1/posts/${encodeURIComponent(postId)}`, {
        method: 'GET',
        expectedStatus: 200,
        cache: 'no-store',
      }),
      postId,
      authorId,
    );
    if (!current) {
      return {
        refusal: {
          ...uncertain(kind, requestedFor),
          error:
            'We could not confirm that this post is still scheduled under your account. No change was attempted.',
        },
      };
    }
    return { current };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return {
        refusal: {
          ...uncertain(kind, requestedFor),
          error: 'This post is no longer available as a scheduled post. No change was attempted.',
        },
      };
    }
    return {
      refusal: {
        error:
          'We could not check the current scheduled post. No change was attempted. Try again when available.',
      },
    };
  }
}

function writeFailure(
  error: unknown,
  kind: 'move' | 'publish',
  requestedFor?: string,
): ScheduleActionResult {
  if (
    !(error instanceof ApiError) ||
    error.status === 408 ||
    error.status >= 500 ||
    (error.status >= 200 && error.status < 300)
  ) {
    return uncertain(kind, requestedFor);
  }
  if (error.status === 404 || error.status === 409) {
    return { ...uncertain(kind, requestedFor), error: describe(error).error };
  }
  return describe(error);
}

/** @param scheduledFor an ISO instant, converted in the browser from its local time. */
export async function reschedulePost(
  ownerId: string,
  postId: string,
  scheduledFor: string,
): Promise<ScheduleActionResult> {
  if (!UUID.test(postId)) {
    return { error: 'That is not a post.' };
  }
  if (!isUuid(ownerId))
    return {
      error: 'The original publishing identity could not be confirmed. No change was attempted.',
    };
  const requestedFor = absoluteInstant(scheduledFor);
  if (!requestedFor) {
    return { error: 'Choose a date and time.', timeError: 'Choose a date and time.' };
  }
  const preparation = await prepare(ownerId, postId, 'move', requestedFor);
  if ('refusal' in preparation) return preparation.refusal;
  let raw: unknown;
  try {
    raw = await api<unknown>(`/api/v1/posts/${encodeURIComponent(postId)}/schedule`, {
      method: 'PATCH',
      body: { scheduledFor: requestedFor },
      expectedStatus: 200,
    });
  } catch (error) {
    return writeFailure(error, 'move', requestedFor);
  }
  const receipt = checkedScheduledMutation(raw, preparation.current, requestedFor);
  if (!receipt) return uncertain('move', requestedFor);
  // The client applies this exact receipt locally. Immediate Flight revalidation can replace the
  // row before the Server Action acknowledgement is displayed; the next explicit refresh reads it fresh.
  return { receipt, success: 'Moved.' };
}

export async function publishNow(ownerId: string, postId: string): Promise<ScheduleActionResult> {
  if (!UUID.test(postId)) {
    return { error: 'That is not a post.' };
  }
  if (!isUuid(ownerId))
    return {
      error: 'The original publishing identity could not be confirmed. No change was attempted.',
    };
  const preparation = await prepare(ownerId, postId, 'publish');
  if ('refusal' in preparation) return preparation.refusal;
  let raw: unknown;
  try {
    raw = await api<unknown>(`/api/v1/posts/${encodeURIComponent(postId)}/publish-now`, {
      method: 'POST',
      expectedStatus: 200,
    });
  } catch (error) {
    return writeFailure(error, 'publish');
  }
  const receipt = checkedScheduledMutation(raw, preparation.current);
  if (!receipt) return uncertain('publish');
  // Keep the acknowledged row visible until the creator chooses to refresh the scheduled list.
  return { receipt, success: 'Published to the selected audience.' };
}

export async function deleteScheduled(
  ownerId: string,
  postId: string,
): Promise<ScheduleActionResult> {
  if (!UUID.test(postId)) {
    return { error: 'That is not a post.' };
  }
  if (!isUuid(ownerId))
    return {
      error: 'The original publishing identity could not be confirmed. No change was attempted.',
    };
  try {
    const current = ownAuthorId(
      await api<unknown>('/api/v1/users/me', {
        method: 'GET',
        expectedStatus: 200,
        cache: 'no-store',
      }),
    );
    if (current !== ownerId)
      return {
        error: 'The original publishing identity could not be confirmed. No change was attempted.',
      };
  } catch {
    return {
      error: 'The original publishing identity could not be confirmed. No change was attempted.',
    };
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
