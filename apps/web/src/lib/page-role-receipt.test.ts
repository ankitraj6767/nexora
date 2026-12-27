import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { assignPageRole, removePageRole } from '@/app/(app)/pages/[pageId]/page-manage-actions';
import {
  currentRoleSearch,
  exactRoleReceipt,
  pageRoleScope,
  visiblePageRoster,
  type PageRoleTarget,
} from './page-role-receipt';
import type { PageMemberView, PageView, SearchHit, SearchResults } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const viewer = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  owner = '33333333-3333-4333-8333-333333333333',
  member = '44444444-4444-4444-8444-444444444444',
  candidate = '55555555-5555-4555-8555-555555555555';
const page = { id: pageId, ownerUserId: owner, viewerRole: 'ADMIN' } as PageView;
const scope = { pageId, viewerId: viewer, ownerId: owner };
const since = '2026-12-25T02:00:00.123456Z';
const roster: PageMemberView[] = [
  { userId: viewer, role: 'ADMIN', since },
  { userId: owner, role: 'ADMIN', since },
  { userId: member, role: 'EDITOR', since, handle: 'synthetic-member' },
];
const target: PageRoleTarget = { kind: 'member', userId: member, role: 'EDITOR', since };
const searchTarget: PageRoleTarget = {
  kind: 'search',
  userId: candidate,
  handle: 'synthetic-candidate',
  query: 'candidate',
};
const hit: SearchHit = {
  type: 'USER',
  id: candidate,
  handle: 'synthetic-candidate',
  title: 'Candidate',
  matchedTerms: [],
  verified: false,
  popularity: 0,
};
const search: SearchResults = { results: [hit], hasMore: false, degraded: false };
const unconfirmed = { ok: false, unconfirmed: true },
  strict = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
function reads(rows: unknown = roster) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(rows);
}
beforeEach(() => vi.resetAllMocks());
it('requires exact current ADMIN actor and visible own admin roster; malformed and duplicate rows are unavailable', () => {
  expect(pageRoleScope(page, pageId, viewer)).toEqual(scope);
  expect(pageRoleScope({ ...page, viewerRole: 'EDITOR' }, pageId, viewer)).toBeNull();
  expect(pageRoleScope(page, pageId, null)).toBeNull();
  for (const rows of [
    undefined,
    [],
    [roster[1]],
    [...roster, roster[1]],
    [...roster, { ...roster[2], since: 'invalid' }],
  ])
    expect(visiblePageRoster(rows, scope)).toBeNull();
  // The owner can be filtered, so no visible count/absence is inferred.
  expect(visiblePageRoster([roster[0], roster[2]], scope)).toEqual([roster[0], roster[2]]);
});
it('requires exact visible target role and incarnation; no malformed receipt confirms', () => {
  expect(exactRoleReceipt(roster, scope, target, 'EDITOR')).toBe(true);
  expect(exactRoleReceipt(roster, scope, target, 'ADMIN')).toBe(false);
  expect(
    exactRoleReceipt(
      [roster[0], roster[1], { ...roster[2], since: '2026-12-26T00:00:00Z' }],
      scope,
      target,
      'EDITOR',
    ),
  ).toBe(false);
  expect(exactRoleReceipt([roster[0], roster[1]], scope, target, 'EDITOR')).toBe(false);
});
it('search excludes self, owner and currently visible holders without claiming hidden absence', () => {
  expect(currentRoleSearch(search, scope, roster)).toEqual([
    { userId: candidate, handle: 'synthetic-candidate', name: 'Candidate' },
  ]);
  expect(
    currentRoleSearch(
      {
        ...search,
        results: [
          { ...hit, id: owner },
          { ...hit, id: viewer },
          { ...hit, id: member },
        ],
      },
      scope,
      roster,
    ),
  ).toEqual([]);
  expect(currentRoleSearch({ ...search, results: [hit, hit] }, scope, roster)).toBeNull();
});
it('assigns exactly one desired role with a native200 visible matching selected row', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce([roster[0], roster[1], { ...roster[2], role: 'ANALYST' }]);
  expect(await assignPageRole(scope, target, 'ANALYST')).toEqual({ ok: true });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}/roles`, {
    method: 'POST',
    body: { userId: member, role: 'ANALYST' },
    ...strict,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('current selected role or owner change and old actor retire without mutation', async () => {
  reads([roster[0], roster[1], { ...roster[2], role: 'ANALYST' }]);
  expect(await assignPageRole(scope, target, 'ADMIN')).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner });
  expect(await removePageRole(scope, target)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  expect(await assignPageRole(scope, { ...target, userId: owner }, 'ADMIN')).toEqual(unconfirmed);
  expect(api).not.toHaveBeenCalled();
});
it('requires same currently visible search candidate and confirms desired upsert, not created role', async () => {
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(search)
    .mockResolvedValueOnce([...roster, { userId: candidate, role: 'ANALYST', since }]);
  expect(await assignPageRole(scope, searchTarget, 'ANALYST')).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/search/users?q=candidate&limit=15', strict);
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}/roles`, {
    method: 'POST',
    body: { userId: candidate, role: 'ANALYST' },
    ...strict,
  });
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce({ ...search, results: [] });
  expect(await assignPageRole(scope, searchTarget, 'ANALYST')).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(4);
});
it('lost and missing native receipt are unconfirmed, no replay', async () => {
  reads();
  vi.mocked(api).mockRejectedValueOnce(new Error('lost response'));
  expect(await assignPageRole(scope, target, 'ADMIN')).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce(roster);
  expect(await assignPageRole(scope, target, 'ADMIN')).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(4);
});
it('removes selected current role only on exact empty native204, no absence or replay inference', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await removePageRole(scope, target)).toEqual({ ok: true });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}/roles/${member}`, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
    noRetry: true,
  });
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'missing'));
  expect(await removePageRole(scope, target)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(4);
});
