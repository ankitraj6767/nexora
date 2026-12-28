'use server';
import { api, ApiError } from '@/lib/api';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import { exactSavedCollections, exactSavedPage, savedOwner } from '@/lib/saved-page';
import { savedCollectionName } from '@/lib/saved-collection-name';
export type FilingDestination = { mode: 'default' } | { mode: 'existing' | 'new'; name: string };
export type FilingInput = { viewerId: string; postId: string; destination: FilingDestination };
export type FilingReceipt =
  | { kind: 'confirmed'; collection: string | null; created: boolean }
  | { kind: 'retired' | 'review' | 'rejected' };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
async function principal(owner: string): Promise<'current' | 'retired' | 'review'> {
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', scope);
    return !savedOwner(me?.userId) ? 'review' : me.userId === owner ? 'current' : 'retired';
  } catch (error) {
    return error instanceof ApiError && [401, 403].includes(error.status) ? 'retired' : 'review';
  }
}
/** Explicit desired filing, not a CAS or add-only operation. The selected bookmark must be
 * currently saved before the write. Native may save it again if another session removes it later. */
export async function fileOwnSavedPost(input: FilingInput): Promise<FilingReceipt> {
  if (!input || !savedOwner(input.viewerId)) return { kind: 'retired' };
  if (!savedOwner(input.postId) || !input.destination) return { kind: 'rejected' };
  const { viewerId, postId, destination } = input;
  if (
    destination.mode !== 'default' &&
    (!['existing', 'new'].includes(destination.mode) || !savedCollectionName(destination.name))
  )
    return { kind: 'rejected' };
  const collection = destination.mode === 'default' ? null : destination.name;
  const owner = await principal(viewerId);
  if (owner !== 'current') return { kind: owner };
  try {
    const selected = await api<{ id?: unknown; viewerBookmarked?: unknown }>(
      `/api/v1/posts/${postId}`,
      scope,
    );
    if (selected?.id !== postId || selected.viewerBookmarked !== true) return { kind: 'review' };
    const available = exactSavedCollections(
      await api<unknown>('/api/v1/bookmarks/collections', scope),
    );
    if (
      !available ||
      (destination.mode === 'existing' && !available.some((row) => row.name === collection))
    )
      return { kind: 'review' };
    const receipt = await api<{
      postId?: unknown;
      collection?: unknown;
      savedAt?: unknown;
      created?: unknown;
    }>(`/api/v1/posts/${postId}/bookmark`, { method: 'PUT', body: { collection }, ...scope });
    if (
      receipt?.postId !== postId ||
      (receipt.collection ?? null) !== collection ||
      !canonicalInboxBefore(receipt.savedAt) ||
      typeof receipt.created !== 'boolean'
    )
      return { kind: 'review' };
    const current = await principal(viewerId);
    if (current !== 'current') return { kind: current };
    const collections = exactSavedCollections(
      await api<unknown>('/api/v1/bookmarks/collections', scope),
    );
    if (!collections?.some((row) => row.name === collection)) return { kind: 'review' };
    const query = new URLSearchParams({ limit: '20', collection: collection ?? '' });
    const page = exactSavedPage(await api<unknown>(`/api/v1/bookmarks?${query}`, scope));
    // An older savedAt preserves ordering. Absence in this bounded current page is not failure
    // or proof of placement; explicit review only, never a broad scan or repeat mutation.
    if (!page?.items.some((row) => row.id === postId && row.viewerBookmarked === true))
      return { kind: 'review' };
    return { kind: 'confirmed', collection, created: receipt.created };
  } catch {
    return { kind: 'review' };
  }
}
