'use server';
import { api, ApiError } from '@/lib/api';
import { exactSavedCollections, savedOwner } from '@/lib/saved-page';
import { savedCollectionName } from '@/lib/saved-collection-name';
export type RenameCollectionInput = {
  viewerId: string;
  from: string;
  to: string;
  mergeConfirmed: boolean;
};
export type RenameCollectionReceipt =
  | { kind: 'confirmed'; to: string; moved: number }
  | { kind: 'retired' | 'review' | 'rejected' };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
async function currentOwner(viewerId: string): Promise<'current' | 'retired' | 'review'> {
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', scope);
    return !savedOwner(me?.userId) ? 'review' : me.userId === viewerId ? 'current' : 'retired';
  } catch (error) {
    return error instanceof ApiError && [401, 403].includes(error.status) ? 'retired' : 'review';
  }
}
/** Native owner lock serializes the rename, not the independent preflight. Same-name labels merge. */
export async function renameOwnCollection(
  input: RenameCollectionInput,
): Promise<RenameCollectionReceipt> {
  if (!input || !savedOwner(input.viewerId)) return { kind: 'retired' };
  if (
    !savedCollectionName(input.from) ||
    !savedCollectionName(input.to) ||
    input.from === input.to ||
    typeof input.mergeConfirmed !== 'boolean'
  )
    return { kind: 'rejected' };
  const { viewerId, from, to, mergeConfirmed } = input;
  const principal = await currentOwner(viewerId);
  if (principal !== 'current') return { kind: principal };
  try {
    const before = exactSavedCollections(
      await api<unknown>('/api/v1/bookmarks/collections', scope),
    );
    if (
      !before ||
      !before.some((row) => row.name === from) ||
      (before.some((row) => row.name === to) && !mergeConfirmed)
    )
      return { kind: 'review' };
    const receipt = await api<{ moved?: unknown }>('/api/v1/bookmarks/collections/rename', {
      method: 'POST',
      body: { from, to },
      ...scope,
    });
    if (
      typeof receipt?.moved !== 'number' ||
      !Number.isSafeInteger(receipt.moved) ||
      receipt.moved < 1 ||
      receipt.moved > 2147483647
    )
      return { kind: 'review' };
    const current = await currentOwner(viewerId);
    if (current !== 'current') return { kind: current };
    const after = exactSavedCollections(await api<unknown>('/api/v1/bookmarks/collections', scope));
    const target = after?.find((row) => row.name === to);
    if (!after || after.some((row) => row.name === from) || !target || target.count < receipt.moved)
      return { kind: 'review' };
    return { kind: 'confirmed', to, moved: receipt.moved };
  } catch {
    return { kind: 'review' };
  }
}
