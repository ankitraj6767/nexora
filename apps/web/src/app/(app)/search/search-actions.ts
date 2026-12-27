'use server';

import { api } from '@/lib/api';
import { currentSearchOwner, recentSearchOwner } from './search-recent';

export type ClearHistoryReceipt = { kind: 'confirmed' | 'unconfirmed' | 'scope-changed' };

/** Only the owner captured by the currently rendered private history can clear it. */
export async function clearSearchHistory(expectedOwner: string): Promise<ClearHistoryReceipt> {
  if (!recentSearchOwner(expectedOwner) || (await currentSearchOwner()) !== expectedOwner)
    return { kind: 'scope-changed' };
  try {
    await api<void>('/api/v1/search/recent', {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { kind: 'confirmed' };
  } catch {
    // A transport loss is not a known failure. The user can explicitly review, never replay here.
    return { kind: 'unconfirmed' };
  }
}
