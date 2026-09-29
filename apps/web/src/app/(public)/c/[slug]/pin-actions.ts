'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { PostView } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';

/**
 * Pinning a community post to the top of its page: `PUT/DELETE /api/v1/communities/{id}/pins/{postId}`.
 * Owners and moderators only — the server answers 403 to anybody else.
 *
 * At the cap the server refuses with `VALIDATION_FAILED` and the field code `TOO_MANY_PINS`. That code is
 * returned as `code` so the button can say "unpin one first" in the reader's language; the cap itself is
 * server configuration and is not repeated here.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function failure(error: unknown): ActionResult {
  if (error instanceof ApiError) {
    return {
      ok: false,
      error: error.fieldMessage('postId') ?? error.message,
      code: error.fieldCode('postId') ?? error.code,
    };
  }
  return { ok: false };
}

export async function pinCommunityPost(
  communityId: string,
  slug: string,
  postId: string,
): Promise<ActionResult> {
  if (!UUID.test(communityId) || !UUID.test(postId)) {
    return { ok: false, code: 'INVALID' };
  }
  try {
    await api<PostView[]>(`/api/v1/communities/${communityId}/pins/${postId}`, { method: 'PUT' });
    revalidatePath(`/c/${slug}`);
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

export async function unpinCommunityPost(
  communityId: string,
  slug: string,
  postId: string,
): Promise<ActionResult> {
  if (!UUID.test(communityId) || !UUID.test(postId)) {
    return { ok: false, code: 'INVALID' };
  }
  try {
    await api<void>(`/api/v1/communities/${communityId}/pins/${postId}`, { method: 'DELETE' });
    revalidatePath(`/c/${slug}`);
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
