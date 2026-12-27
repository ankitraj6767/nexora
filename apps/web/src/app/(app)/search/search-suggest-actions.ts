'use server';

import { api } from '@/lib/api';
import { normaliseTag } from '@/lib/hashtags';
import type { Suggestion } from '../../_ui/suggest-actions';
import { currentSearchOwner, ownSearchScope, recentSearchOwner } from './search-recent';

type SuggestionReceipt =
  | { kind: 'ready'; owner: string; query: string; suggestions: Suggestion[]; partial: boolean }
  | { kind: 'unavailable' | 'scope-changed' };
const HANDLE = /^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/;
function exactSuggestions(
  value: unknown,
  kind: 'user' | 'tag',
  limit: number,
): { rows: Suggestion[]; degraded: boolean } | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('results' in value) ||
    !Array.isArray(value.results) ||
    value.results.length > limit ||
    !('hasMore' in value) ||
    typeof value.hasMore !== 'boolean' ||
    !('degraded' in value) ||
    typeof value.degraded !== 'boolean'
  )
    return null;
  const rows: Suggestion[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const hit of value.results as unknown[]) {
    if (
      typeof hit !== 'object' ||
      hit === null ||
      !('id' in hit) ||
      !recentSearchOwner(hit.id) ||
      ids.has(hit.id) ||
      !('type' in hit)
    )
      return null;
    ids.add(hit.id);
    if (kind === 'user') {
      if (
        hit.type !== 'USER' ||
        !('handle' in hit) ||
        typeof hit.handle !== 'string' ||
        !HANDLE.test(hit.handle) ||
        /\.\.|__|\._|_\./.test(hit.handle) ||
        keys.has(hit.handle) ||
        !('verified' in hit) ||
        typeof hit.verified !== 'boolean'
      )
        return null;
      const name = 'title' in hit ? hit.title : undefined;
      if (name != null && typeof name !== 'string') return null;
      keys.add(hit.handle);
      rows.push({
        kind: 'user',
        id: hit.id,
        handle: hit.handle,
        name: typeof name === 'string' && name.trim() ? name : `@${hit.handle}`,
        verified: hit.verified,
      });
    } else {
      if (
        hit.type !== 'HASHTAG' ||
        !('title' in hit) ||
        typeof hit.title !== 'string' ||
        !('popularity' in hit) ||
        typeof hit.popularity !== 'number' ||
        !Number.isSafeInteger(hit.popularity) ||
        hit.popularity < 0
      )
        return null;
      const tag = normaliseTag(hit.title);
      if (!tag || keys.has(tag)) return null;
      keys.add(tag);
      rows.push({ kind: 'tag', id: hit.id, tag, posts: hit.popularity });
    }
  }
  return { rows, degraded: value.degraded };
}

/** Current search-box owner only. Composer/sticker suggestions retain their existing independent
 * workflow; no anonymous fallback or search-history write is introduced here. */
export async function suggestSearchBox(
  query: string,
  expectedOwner: string,
): Promise<SuggestionReceipt> {
  if (!recentSearchOwner(expectedOwner)) return { kind: 'scope-changed' };
  if (typeof query !== 'string' || query.trim() !== query) return { kind: 'unavailable' };
  const term = query.replace(/^[@#]/, '');
  if (Array.from(term).length < 2 || term.length > 100) return { kind: 'unavailable' };
  const people = !query.startsWith('#') && term.length <= 50;
  const tags = !query.startsWith('@');
  if (!people && !tags) return { kind: 'unavailable' };
  const owner = await currentSearchOwner();
  if (!owner) return { kind: 'unavailable' };
  if (owner !== expectedOwner) return { kind: 'scope-changed' };
  const reads: Promise<{ rows: Suggestion[]; degraded: boolean } | null>[] = [];
  if (people)
    reads.push(
      api<unknown>(
        `/api/v1/search/users/suggest?q=${encodeURIComponent(term)}&limit=5`,
        ownSearchScope,
      )
        .then((raw) => exactSuggestions(raw, 'user', 5))
        .catch(() => null),
    );
  if (tags)
    reads.push(
      api<unknown>(`/api/v1/search/hashtags?q=${encodeURIComponent(term)}&limit=4`, ownSearchScope)
        .then((raw) => exactSuggestions(raw, 'tag', 4))
        .catch(() => null),
    );
  const current = await Promise.all(reads);
  const complete = current.filter((bucket) => bucket !== null);
  if (complete.length === 0) return { kind: 'unavailable' };
  return {
    kind: 'ready',
    owner,
    query,
    suggestions: complete.flatMap((bucket) => bucket.rows),
    partial: complete.length !== current.length || complete.some((bucket) => bucket.degraded),
  };
}
