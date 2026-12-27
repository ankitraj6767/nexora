import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { SearchHit, SearchResults } from '@/lib/types';
import { resolveSearchHitVisibility } from './search-hit-visibility';
import { ownSearchScope } from './search-recent';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const stale: SearchHit = {
  id,
  type: 'COMMUNITY',
  title: 'Stale index label',
  snippet: 'Stale private description',
  matchedTerms: ['stale'],
  verified: false,
  popularity: 10,
};
const user: SearchHit = {
  id: other,
  type: 'USER',
  handle: 'fixture.user',
  matchedTerms: [],
  verified: false,
  popularity: 0,
};
const shell = {
  id,
  slug: 'current-community',
  name: 'Current shell',
  description: 'Current authorized copy',
  visibility: 'RESTRICTED',
  viewerBanned: false,
  quarantined: false,
  canRead: false,
  memberCount: 5,
};
const native = (results: SearchHit[], degraded = false): SearchResults => ({
  results,
  degraded,
  hasMore: true,
  nextCursor: 'opaque-native-cursor',
});
beforeEach(() => vi.resetAllMocks());
it('verified native restricted shell uses current display fields only and keeps the native cursor/order', async () => {
  vi.mocked(api).mockResolvedValueOnce(shell);
  const result = await resolveSearchHitVisibility(native([user, stale]));
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/communities/' + id, ownSearchScope);
  expect(result.results).toEqual(
    native([user, { type: 'COMMUNITY', id, matchedTerms: [], verified: false, popularity: 0 }]),
  );
  expect(result.communities.get(id)).toEqual({
    id,
    slug: shell.slug,
    name: shell.name,
    description: shell.description,
    memberCount: 5,
  });
  expect(JSON.stringify(result.results)).not.toContain('Stale');
});
it.each([403, 404])(
  'definitely withheld native %i drops raw title/id before count and rows, not dependency failure',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
    const result = await resolveSearchHitVisibility(native([stale, user]));
    expect(result.results).toEqual(native([user]));
    expect(result.communities.size).toBe(0);
    expect(JSON.stringify(result.results)).not.toContain(id);
    expect(JSON.stringify(result.results)).not.toContain('Stale');
  },
);
it.each([
  { ...shell, id: other },
  { ...shell, slug: 'bad/route' },
  { ...shell, visibility: 'PRIVATE', viewerRole: undefined },
  { ...shell, quarantined: true },
  { ...shell, viewerBanned: true },
  { ...shell, memberCount: -1 },
  null,
])(
  'malformed/unauthorized returned shell is unavailable, never a fallback raw hit %#',
  async (value) => {
    vi.mocked(api).mockResolvedValueOnce(value);
    const result = await resolveSearchHitVisibility(native([stale]));
    expect(result.results).toEqual(native([], true));
    expect(result.communities.size).toBe(0);
  },
);
it('dependency failure is partial, unsupported PAGE/EVENT universal rows do not fan out or render', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  const result = await resolveSearchHitVisibility(
    native([stale, { ...stale, type: 'PAGE' }, { ...stale, type: 'EVENT' }, user]),
  );
  expect(api).toHaveBeenCalledOnce();
  expect(result.results).toEqual(native([user], true));
  expect(result.communities.size).toBe(0);
});
it('existing native degradation and allowed private current member shell are preserved', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    ...shell,
    visibility: 'PRIVATE',
    viewerRole: 'MEMBER',
    canRead: true,
  });
  const result = await resolveSearchHitVisibility(native([stale], true));
  expect(result.results.degraded).toBe(true);
  expect(result.results.results).toHaveLength(1);
  expect(result.communities.get(id)?.name).toBe(shell.name);
});
