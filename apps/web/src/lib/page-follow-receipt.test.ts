import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { exactPageFollowReceipt } from './page-follow-receipt';
import { followPage, unfollowPage } from '@/app/(app)/pages-actions';
import type { PageView } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
const pageId = '11111111-1111-4111-8111-111111111111',
  viewerId = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const page: PageView = {
  id: pageId,
  slug: 'synthetic',
  name: 'Synthetic',
  category: 'Creator',
  ownerUserId: other,
  state: 'PUBLISHED',
  verified: false,
  followerCount: 4,
  viewerFollows: false,
  canPublish: false,
  createdAt: '2026-12-25T00:00:00Z',
};
const owner = { userId: viewerId },
  current = { expectedStatus: 200, rejectRedirect: true, noRetry: true },
  scope = { ok: false, code: 'PAGE_FOLLOW_SCOPE_CHANGED' },
  unknown = { ok: false, code: 'PAGE_FOLLOW_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());
it('current exact native follow200 confirms desired state and authoritative count, never optimistic delta', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, viewerFollows: true, followerCount: 7 });
  expect(await followPage(pageId, viewerId)).toEqual({
    ok: true,
    receipt: { pageId, following: true, followerCount: 7 },
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${pageId}`, current);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${pageId}/followers`, {
    ...current,
    method: 'POST',
  });
});
it('same desired state still receives native exact idempotent200', async () => {
  const following = { ...page, viewerFollows: true };
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(following)
    .mockResolvedValueOnce(following);
  expect((await followPage(pageId, viewerId)).ok).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});
it('native unfollow200 receipt authoritative false', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce({ ...page, viewerFollows: true })
    .mockResolvedValueOnce({ ...page, followerCount: 2 });
  expect(await unfollowPage(pageId, viewerId)).toEqual({
    ok: true,
    receipt: { pageId, following: false, followerCount: 2 },
  });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${pageId}/followers`, {
    ...current,
    method: 'DELETE',
  });
});
it('retired actor stops before any page read/write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await followPage(pageId, viewerId)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  null,
  {},
  { ...page, id: other },
  { ...page, state: 'DRAFT' },
  { ...page, viewerRole: 'ADMIN' },
  { ...page, viewerFollows: null },
  { ...page, followerCount: -1 },
])('invalid current target refuses without mutation %j', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(owner).mockResolvedValueOnce(value);
  expect(await followPage(pageId, viewerId)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  null,
  {},
  page,
  { ...page, viewerFollows: true, id: other },
  { ...page, viewerFollows: true, followerCount: NaN },
  { ...page, viewerFollows: true, state: 'DRAFT' },
])('malformed or wrong desired receipt remains unknown %j', async (value) => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(value);
  expect(await followPage(pageId, viewerId)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('transport loss is never replayed and current denied state is not false success', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new Error('lost'));
  expect(await followPage(pageId, viewerId)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(404, undefined, 'not readable'));
  expect(await followPage(pageId, viewerId)).toEqual(scope);
});
it('exact page receipt excludes roleholder and unknown count', () => {
  expect(exactPageFollowReceipt({ ...page, viewerRole: 'ADMIN' }, pageId)).toBeNull();
  expect(exactPageFollowReceipt({ ...page, followerCount: -1 }, pageId)).toBeNull();
});
