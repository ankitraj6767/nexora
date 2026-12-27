'use server';
import { api } from '@/lib/api';
import { isUuid, ownAuthorId } from './post-receipt';
import {
  checkedSuggestions,
  validSuggestionQuery,
  type Sigil,
  type SuggestionResult,
} from './composer-suggestion-receipt';

const EMPTY: SuggestionResult = { items: [], partial: false };
const READ = { expectedStatus: 200, cache: 'no-store' } as const;
export async function suggestComposer(
  owner: string,
  sigil: Sigil,
  query: string,
): Promise<SuggestionResult> {
  if (!isUuid(owner) || !validSuggestionQuery(sigil, query)) return EMPTY;
  try {
    // Do not fall back to an anonymous query when the composer's current owner is unavailable.
    const actor = ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
    if (actor !== owner) return EMPTY;
    const endpoint = sigil === '@' ? '/api/v1/search/users/suggest' : '/api/v1/search/hashtags';
    const params = new URLSearchParams({ q: query, limit: '6' });
    return (
      checkedSuggestions(
        await api<unknown>(endpoint + '?' + params.toString(), READ),
        sigil,
        query,
      ) ?? EMPTY
    );
  } catch {
    return EMPTY;
  }
}
