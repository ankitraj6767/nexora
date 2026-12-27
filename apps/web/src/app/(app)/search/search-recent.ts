import { api } from '@/lib/api';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import type { RecentSearch } from '@/lib/types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const ownSearchScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
export function recentSearchOwner(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
export async function currentSearchOwner(): Promise<string | null> {
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', ownSearchScope);
    return recentSearchOwner(me?.userId) ? me.userId : null;
  } catch {
    return null;
  }
}

/** A malformed read is not an empty history, nor may part of an unverified response render. */
export function exactRecentSearches(value: unknown): RecentSearch[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const rows: RecentSearch[] = [];
  const seen = new Set<string>();
  for (const candidate of value as unknown[]) {
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      !('query' in candidate) ||
      typeof candidate.query !== 'string' ||
      Array.from(candidate.query).length < 2 ||
      Array.from(candidate.query).length > 200 ||
      seen.has(candidate.query) ||
      !('searchedAt' in candidate) ||
      typeof candidate.searchedAt !== 'string' ||
      !canonicalInboxBefore(candidate.searchedAt)
    )
      return null;
    seen.add(candidate.query);
    rows.push({ query: candidate.query, searchedAt: candidate.searchedAt });
  }
  return rows;
}

export type OwnRecentSearches =
  | { kind: 'ready'; owner: string; items: RecentSearch[] }
  | { kind: 'unavailable' };

export async function loadOwnRecentSearches(): Promise<OwnRecentSearches> {
  const owner = await currentSearchOwner();
  if (!owner) return { kind: 'unavailable' };
  try {
    const items = exactRecentSearches(await api<unknown>('/api/v1/search/recent', ownSearchScope));
    return items === null ? { kind: 'unavailable' } : { kind: 'ready', owner, items };
  } catch {
    return { kind: 'unavailable' };
  }
}
