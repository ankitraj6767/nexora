'use server';

import { api, ApiError } from '@/lib/api';
import type { BookmarkSaved, ProfileView } from '@/lib/types';

/** Saving and unsaving are private current-owner mutations, not a public post counter. */
export interface ActionResult {
  ok: boolean;
  error?: string;
  code?: string;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unconfirmed = { ok: false, code: 'BOOKMARK_UNCONFIRMED' } as const;
const scopeChanged = { ok: false, code: 'BOOKMARK_SCOPE_CHANGED' } as const;

async function currentBookmarkOwner(postId: string, viewerId: string): Promise<boolean> {
  if (
    typeof postId !== 'string' ||
    !UUID.test(postId) ||
    typeof viewerId !== 'string' ||
    !UUID.test(viewerId)
  )
    return false;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    return me?.userId === viewerId;
  } catch {
    return false;
  }
}

function mutationFailure(error: unknown): ActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 404, 408, 409].includes(error.status)
  ) {
    return { ok: false, error: error.message, code: error.code };
  }
  return unconfirmed;
}

export async function savePost(
  postId: string,
  viewerId: string,
  collection?: string,
): Promise<ActionResult> {
  if (collection !== undefined && (typeof collection !== 'string' || collection.trim().length > 60))
    return { ok: false, code: 'VALIDATION_FAILED' };
  if (!(await currentBookmarkOwner(postId, viewerId))) return scopeChanged;
  try {
    // Ordinary save must never move an existing bookmark into the default collection, even
    // if another device saved it after this post was rendered. An explicit collection choice
    // is the legacy deliberate move operation.
    const ordinary = collection === undefined;
    const cleaned = collection?.trim();
    const requested = cleaned === undefined || cleaned === '' ? null : cleaned;
    const receipt = await api<BookmarkSaved>(`/api/v1/posts/${postId}/bookmark`, {
      method: 'PUT',
      body: ordinary ? { preserveExisting: true } : { collection: requested },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    const actual = receipt?.collection ?? null;
    if (
      receipt?.postId !== postId ||
      typeof receipt.created !== 'boolean' ||
      typeof receipt.savedAt !== 'string' ||
      !Number.isFinite(Date.parse(receipt.savedAt)) ||
      (actual !== null && (typeof actual !== 'string' || !actual.trim() || actual.length > 60)) ||
      (!ordinary && actual !== requested) ||
      (ordinary && receipt.created && actual !== null)
    )
      return unconfirmed;
    return { ok: true };
  } catch (error) {
    return mutationFailure(error);
  }
}

export async function unsavePost(postId: string, viewerId: string): Promise<ActionResult> {
  if (!(await currentBookmarkOwner(postId, viewerId))) return scopeChanged;
  try {
    await api<void>(`/api/v1/posts/${postId}/bookmark`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { ok: true };
  } catch (error) {
    return mutationFailure(error);
  }
}
