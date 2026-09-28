'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { normaliseTag, tagPath } from '@/lib/hashtags';
import type { HashtagFollowState } from '@/lib/types';
import { getT } from '@/i18n/server';

export type HashtagFollowResult =
  | { ok: true; following: boolean }
  | { ok: false; error: string; code?: string };

/**
 * Follows or unfollows a tag — `PUT`/`DELETE /hashtags/{tag}/follow` (`HashtagFollowController`).
 *
 * Both calls are idempotent and answer with the state they left behind, so the button renders the server's
 * answer rather than the one it asked for: a double tap cannot leave it showing the wrong state.
 */
export async function setHashtagFollow(
  rawTag: string,
  follow: boolean,
): Promise<HashtagFollowResult> {
  const tag = normaliseTag(rawTag);
  if (!tag) {
    return { ok: false, error: (await getT())('tags.followFailed') };
  }
  const path = `/api/v1/hashtags/${encodeURIComponent(tag)}/follow`;
  try {
    const state = await api<HashtagFollowState>(path, { method: follow ? 'PUT' : 'DELETE' });
    revalidatePath(tagPath(tag));
    return { ok: true, following: state.following };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: (await getT())('tags.followFailed') };
  }
}
