import { api, ApiError } from '@/lib/api';
import type { CommunityView, SearchHit, SearchResults } from '@/lib/types';
import { ownSearchScope, recentSearchOwner } from './search-recent';

export type SearchCommunity = Pick<
  CommunityView,
  'id' | 'slug' | 'name' | 'description' | 'memberCount'
>;

function exactShell(value: unknown, id: string): SearchCommunity | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Partial<CommunityView>;
  if (
    row.id !== id ||
    typeof row.slug !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(row.slug) ||
    typeof row.name !== 'string' ||
    !row.name.trim() ||
    (row.description != null && typeof row.description !== 'string') ||
    typeof row.memberCount !== 'number' ||
    !Number.isSafeInteger(row.memberCount) ||
    row.memberCount < 0 ||
    !['PUBLIC', 'RESTRICTED', 'PRIVATE'].includes(row.visibility ?? '') ||
    typeof row.canRead !== 'boolean' ||
    typeof row.viewerBanned !== 'boolean' ||
    typeof row.quarantined !== 'boolean' ||
    (row.viewerRole != null && !['OWNER', 'MODERATOR', 'MEMBER'].includes(row.viewerRole))
  )
    return null;
  // A restricted public shell may legitimately have canRead=false, but never a private or
  // quarantined outsider shell. A banned actor must not get index fallback text.
  if (
    row.viewerBanned ||
    ((row.visibility === 'PRIVATE' || row.quarantined) && (!row.viewerRole || !row.canRead))
  )
    return null;
  return {
    id,
    slug: row.slug,
    name: row.name,
    memberCount: row.memberCount,
    ...(row.description ? { description: row.description } : {}),
  };
}
type Resolution =
  | { kind: 'visible'; hit: SearchHit; community?: SearchCommunity }
  | { kind: 'withheld' | 'unavailable' };

/** Universal search may carry a stale community index hit. Its current shell, never the raw
 * index title/snippet, is the authority. Drop denied/unavailable rows before any UI/count/event,
 * preserve the native continuation token, and signal dependency uncertainty separately. */
export async function resolveSearchHitVisibility(results: SearchResults): Promise<{
  results: SearchResults;
  communities: Map<string, SearchCommunity>;
}> {
  if (
    !Array.isArray(results?.results) ||
    results.results.length > 25 ||
    typeof results.hasMore !== 'boolean' ||
    typeof results.degraded !== 'boolean'
  ) {
    throw new Error('Unavailable search results');
  }
  const decisions: Resolution[] = await Promise.all(
    results.results.map(async (hit): Promise<Resolution> => {
      if (!hit || typeof hit !== 'object') return { kind: 'unavailable' };
      if (hit.type === 'USER' || hit.type === 'POST' || hit.type === 'HASHTAG')
        return { kind: 'visible', hit };
      // PAGE/EVENT and unknown future types have no current universal native projection.
      // The dedicated native tabs remain independent; do not fan out or render raw labels.
      if (hit.type !== 'COMMUNITY') return { kind: 'unavailable' };
      if (!recentSearchOwner(hit.id)) return { kind: 'unavailable' };
      try {
        const row = exactShell(
          await api<unknown>(`/api/v1/communities/${hit.id}`, ownSearchScope),
          hit.id,
        );
        if (!row) return { kind: 'unavailable' };
        return {
          kind: 'visible',
          community: row,
          hit: {
            type: 'COMMUNITY',
            id: row.id,
            matchedTerms: [],
            verified: false,
            popularity: 0,
          },
        };
      } catch (caught) {
        return {
          kind:
            caught instanceof ApiError && (caught.status === 403 || caught.status === 404)
              ? 'withheld'
              : 'unavailable',
        };
      }
    }),
  );
  const visible = decisions.filter(
    (row): row is Extract<Resolution, { kind: 'visible' }> => row.kind === 'visible',
  );
  return {
    results: {
      ...results,
      results: visible.map((row) => row.hit),
      degraded: results.degraded || decisions.some((row) => row.kind === 'unavailable'),
    },
    communities: new Map(
      visible.flatMap((row) => (row.community ? [[row.community.id, row.community] as const] : [])),
    ),
  };
}
