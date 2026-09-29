'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { CommunityRemovalReason } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';

/**
 * A community moderator removes a published post: `DELETE /api/v1/communities/{id}/posts/{postId}` with
 * `{ reason, note? }` (V1078). Owners and moderators only, and only posts by somebody they outrank — the server
 * answers 403 otherwise and 404 for a post that is gone, held, or by somebody in a block with the moderator.
 * Idempotent: removing a removed post succeeds.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASONS = new Set<CommunityRemovalReason>([
  'BREAKS_RULES',
  'OFF_TOPIC',
  'SPAM',
  'HARASSMENT',
  'OTHER',
]);
/** `CommunityPostRemovalService.NOTE_MAX`. */
const NOTE_MAX = 400;

export async function removeCommunityPost(
  communityId: string,
  slug: string,
  postId: string,
  reason: CommunityRemovalReason,
  note: string,
): Promise<ActionResult> {
  const trimmed = note.trim();
  if (!UUID.test(communityId) || !UUID.test(postId) || !REASONS.has(reason)) {
    return { ok: false, code: 'INVALID' };
  }
  if (Array.from(trimmed).length > NOTE_MAX) {
    return { ok: false, code: 'TOO_LONG' };
  }
  try {
    await api<void>(`/api/v1/communities/${communityId}/posts/${postId}`, {
      method: 'DELETE',
      body: trimmed ? { reason, note: trimmed } : { reason },
    });
    revalidatePath(`/c/${slug}`);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        ok: false,
        error: error.fieldMessage('note') ?? error.fieldMessage('reason') ?? error.message,
        code: error.code,
      };
    }
    return { ok: false };
  }
}
