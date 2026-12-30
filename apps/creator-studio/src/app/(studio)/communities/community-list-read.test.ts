import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedCommunityList,
  checkedCommunityPage,
  readCommunityList,
  memberSum,
} from './community-list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const member = '00000000-0000-4000-8000-000000000004';
const mod = '00000000-0000-4000-8000-000000000005';
const date = '2026-12-26T00:00:00Z';
const own = { userId: actor, isSelf: true };
const community = {
  id,
  ownerId: actor,
  name: 'Synthetic community',
  slug: 'synthetic-community',
  visibility: 'PRIVATE',
  viewerRole: 'OWNER',
  memberCount: 1,
  postCount: 0,
  approvalRequired: true,
  postApprovalRequired: true,
  viewerBanned: false,
  viewerRequestPending: false,
  canRead: true,
  quarantined: false,
  createdAt: date,
};
const plain = { ...community, id: member, ownerId: other, viewerRole: 'MEMBER', memberCount: 9 };
const moderator = {
  ...community,
  id: mod,
  ownerId: other,
  viewerRole: 'MODERATOR',
  memberCount: 3,
};
const request = {
  id: other,
  communityId: id,
  userId: other,
  state: 'PENDING',
  createdAt: date,
  message: 'Synthetic private applicant text',
};
const held = {
  id: other,
  communityId: id,
  authorId: other,
  isOwn: false,
  state: 'PENDING_APPROVAL',
  pendingApproval: true,
  createdAt: date,
  body: 'Synthetic private held body',
};
const read = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native current self and bounded membership list; only actual owner/mod queues, count-only output', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ items: [community, plain, moderator], nextCursor: null })
    .mockResolvedValueOnce({ items: [request], nextCursor: 'next_cursor', totalCount: 123 })
    .mockResolvedValueOnce([held])
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    )
    .mockResolvedValueOnce([{}]);
  const result = await readCommunityList();
  expect(result).toMatchObject({
    status: 'ready',
    listed: 3,
    memberOnly: 1,
    memberSum: 4,
    rows: [
      {
        community: { id, viewerRole: 'OWNER' },
        requests: { status: 'ready', visible: 1, more: true },
        pending: { status: 'ready', visible: 1, more: false },
      },
      {
        community: { id: mod, viewerRole: 'MODERATOR' },
        requests: { status: 'denied' },
        pending: { status: 'unavailable' },
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain('Synthetic private');
  expect(JSON.stringify(result)).not.toContain('123');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/communities/mine?limit=50', read);
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/communities/' + id + '/join-requests?limit=50',
    read,
  );
  expect(api).toHaveBeenNthCalledWith(
    4,
    '/api/v1/posts/community/' + id + '/pending?limit=50',
    read,
  );
  expect(api).toHaveBeenNthCalledWith(
    5,
    '/api/v1/communities/' + mod + '/join-requests?limit=50',
    read,
  );
  expect(api).toHaveBeenNthCalledWith(
    6,
    '/api/v1/posts/community/' + mod + '/pending?limit=50',
    read,
  );
  expect(api).toHaveBeenCalledTimes(6);
});
it.each([
  { ...community, id: 'bad' },
  { ...community, ownerId: other },
  { ...community, viewerRole: 'ADMIN' },
  { ...community, viewerRole: null },
  { ...community, viewerBanned: true },
  { ...community, memberCount: -1 },
  { ...community, quarantined: 'false' },
])('bad own membership row cannot fan out private queue %j', (raw) =>
  expect(checkedCommunityList({ items: [raw] }, actor)).toBeNull(),
);
it('real bounded list no cursor, duplicate rejected, current member-only row valid', () => {
  expect(checkedCommunityList({ items: [plain], nextCursor: null }, actor)?.[0]?.viewerRole).toBe(
    'MEMBER',
  );
  expect(checkedCommunityList({ items: [community, community] }, actor)).toBeNull();
  expect(checkedCommunityList({ items: [community], nextCursor: 'not/native' }, actor)).toBeNull();
  expect(checkedCommunityList({ items: [] }, actor)).toEqual([]);
});
it('unconfirmed actor or list skips all queues, native denied distinct', async () => {
  vi.mocked(api).mockResolvedValueOnce({ ...own, isSelf: false });
  expect(await readCommunityList()).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ items: [{}] });
  expect(await readCommunityList()).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
  expect(await readCommunityList()).toEqual({ status: 'denied' });
});
it('actual member-only list no moderation reads and safe sum does not overflow', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ items: [plain] });
  expect(await readCommunityList()).toEqual({
    status: 'ready',
    rows: [],
    memberOnly: 1,
    listed: 1,
    memberSum: 0,
    nextCursor: null,
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(memberSum([{ memberCount: Number.MAX_SAFE_INTEGER }, { memberCount: 1 }])).toBeNull();
});
it('wrong-target rows and filtered zero continuation independent, no hidden total shown', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ items: [community] })
    .mockResolvedValueOnce({ items: [], nextCursor: 'next_cursor', totalCount: 99 })
    .mockResolvedValueOnce([{ ...held, communityId: other }]);
  const result = await readCommunityList();
  expect(result).toMatchObject({
    status: 'ready',
    rows: [
      { requests: { status: 'ready', visible: 0, more: true }, pending: { status: 'unavailable' } },
    ],
  });
  expect(JSON.stringify(result)).not.toContain('99');
});

it('opaque native continuation survives member-only page and invalid or repeated cursor never loads queue data', async () => {
  const raw = { items: [plain], nextCursor: 'opaque_next', totalCount: null };
  expect(checkedCommunityPage(raw, actor, 'opaque_next')).toBeNull();
  vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(raw);
  expect(await readCommunityList('opaque_current')).toEqual({
    status: 'ready',
    rows: [],
    memberOnly: 1,
    listed: 1,
    memberSum: 0,
    nextCursor: 'opaque_next',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/communities/mine?limit=50&cursor=opaque_current',
    read,
  );
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api).mockReset();
  expect(await readCommunityList(['x', 'y'])).toEqual({ status: 'invalid' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Invalid' } }, ''),
    );
  expect(await readCommunityList('stale_opaque')).toEqual({ status: 'invalid' });
  expect(api).toHaveBeenCalledTimes(2);
});
