'use server';

import { api } from '@/lib/api';
import type { SearchResults } from '@/lib/types';
import { messageDraftScope } from './message-draft-scope';

export async function searchMessagePeople(
  expectedViewerId: string,
  input: string,
): Promise<
  | {
      ok: true;
      candidates: { userId: string; handle: string; displayName?: string; verified: boolean }[];
      partial: boolean;
    }
  | { ok: false; reason: 'changed' | 'unavailable' }
> {
  const scope = await messageDraftScope(expectedViewerId);
  if (scope !== 'current') return { ok: false, reason: scope };
  if (typeof input !== 'string' || input.length > 200) return { ok: false, reason: 'unavailable' };
  const query = input.trim();
  if (query === '') return { ok: true, candidates: [], partial: false };
  try {
    const results = await api<SearchResults>(
      `/api/v1/search/users?q=${encodeURIComponent(query)}&limit=25`,
    );
    if (!Array.isArray(results?.results) || typeof results.degraded !== 'boolean') {
      return { ok: false, reason: 'unavailable' };
    }
    const seen = new Set<string>();
    const candidates = results.results.flatMap((hit) => {
      if (
        hit?.type !== 'USER' ||
        typeof hit.id !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(hit.id) ||
        typeof hit.handle !== 'string' ||
        !hit.handle ||
        hit.id === expectedViewerId ||
        seen.has(hit.id)
      )
        return [];
      seen.add(hit.id);
      return [
        {
          userId: hit.id,
          handle: hit.handle,
          displayName: typeof hit.title === 'string' ? hit.title : undefined,
          verified: hit.verified === true,
        },
      ];
    });
    return { ok: true, candidates, partial: results.degraded };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}
