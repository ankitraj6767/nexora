'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { BookmarkSaved } from '@/lib/types';

/**
 * Saving and unsaving posts.
 *
 * A bookmark is private — no other surface reports that a post was saved — so these mutate only the
 * caller's own list. Both endpoints are idempotent on the server, so a double click cannot produce a
 * conflict. Each returns the shared `ActionResult` shape rather than throwing, so a rate-limit reply
 * renders as an inline message instead of Next's error boundary.
 */

export interface ActionResult {
  ok: boolean;
  error?: string;
  code?: string;
}

export async function savePost(postId: string, collection?: string): Promise<ActionResult> {
  try {
    await api<BookmarkSaved>(`/api/v1/posts/${encodeURIComponent(postId)}/bookmark`, {
      method: 'PUT',
      body: collection ? { collection } : {},
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not save that. Try again.' };
  }
  revalidatePath('/saved');
  return { ok: true };
}

export async function unsavePost(postId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/posts/${encodeURIComponent(postId)}/bookmark`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not remove that. Try again.' };
  }
  revalidatePath('/saved');
  return { ok: true };
}
