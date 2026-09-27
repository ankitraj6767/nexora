'use server';

import { api } from '@/lib/api';
import type { SearchResults } from '@/lib/types';
import { normaliseTag } from '@/lib/hashtags';

/**
 * Type-ahead for the composer's @mentions and #hashtags, and for the search box.
 *
 * <h2>The endpoints chosen, and why these two</h2>
 * `GET /search/users/suggest` is prefix-only, capped, and deliberately not written to the caller's search
 * history — so a type-ahead does not fill somebody's history with every prefix of every word they typed. That
 * is exactly why it exists and why the full `/search/users` is not used here. `GET /search/hashtags` is
 * ungated by design (a tag document has no author).
 *
 * Both share the caller's search rate-limit budget, so the callers debounce and never ask for fewer than the
 * server's two-character minimum. A failure is an empty list: a type-ahead that errors should quietly offer
 * nothing, not interrupt somebody mid-sentence.
 */
export interface UserSuggestion {
  kind: 'user';
  id: string;
  handle: string;
  name: string;
  verified: boolean;
}

export interface TagSuggestion {
  kind: 'tag';
  id: string;
  tag: string;
  posts: number;
}

export type Suggestion = UserSuggestion | TagSuggestion;

const MIN_QUERY = 2;

export async function suggestUsers(query: string, limit = 6): Promise<UserSuggestion[]> {
  const q = query.trim().replace(/^@/, '');
  if (Array.from(q).length < MIN_QUERY || q.length > 50) {
    return [];
  }
  try {
    const results = await api<SearchResults>(
      `/api/v1/search/users/suggest?q=${encodeURIComponent(q)}&limit=${Math.min(limit, 10)}`,
    );
    return results.results
      .filter((hit) => hit.type === 'USER' && hit.handle)
      .map((hit) => ({
        kind: 'user' as const,
        id: hit.id,
        handle: hit.handle ?? '',
        name: hit.title ?? `@${hit.handle}`,
        verified: hit.verified,
      }));
  } catch {
    return [];
  }
}

export async function suggestTags(query: string, limit = 6): Promise<TagSuggestion[]> {
  const q = query.trim().replace(/^#/, '');
  if (Array.from(q).length < MIN_QUERY || q.length > 100) {
    return [];
  }
  try {
    const results = await api<SearchResults>(
      `/api/v1/search/hashtags?q=${encodeURIComponent(q)}&limit=${Math.min(limit, 10)}`,
    );
    return results.results
      .filter((hit) => hit.type === 'HASHTAG')
      .map((hit) => ({
        kind: 'tag' as const,
        id: hit.id,
        tag: normaliseTag(hit.title) ?? (hit.title ?? '').replace(/^#/, ''),
        posts: hit.popularity,
      }))
      .filter((suggestion) => suggestion.tag !== '');
  } catch {
    return [];
  }
}
