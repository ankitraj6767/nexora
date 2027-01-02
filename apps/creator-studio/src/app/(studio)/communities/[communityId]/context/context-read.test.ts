import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedRules, checkedAnnouncements, readContext } from './context-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003',
  a = '00000000-0000-4000-8000-000000000004',
  b = '00000000-0000-4000-8000-000000000005';
const time = '2026-12-27T00:00:00.123456Z';
const community = {
  id,
  ownerId: owner,
  name: 'Synthetic community',
  slug: 'synthetic',
  visibility: 'PRIVATE',
  viewerRole: 'OWNER',
  memberCount: 3,
  postCount: 1,
  approvalRequired: true,
  postApprovalRequired: true,
  viewerBanned: false,
  viewerRequestPending: false,
  canRead: true,
  quarantined: false,
  createdAt: time,
};
const me = { userId: owner, isSelf: true };
const rules = [
  { id: a, sortOrder: 2, title: 'Be kind', description: 'Synthetic text' },
  { id: b, sortOrder: 7, title: 'Stay on topic' },
];
const announcements = [
  {
    id: b,
    communityId: id,
    body: 'Newest synthetic notice',
    createdAt: time,
    pinnedUntil: null,
    createdBy: other,
    createdByHandle: 'never-display',
    postId: a,
  },
  {
    id: a,
    communityId: id,
    body: 'Older synthetic notice',
    createdAt: '2026-12-27T00:00:00.123455Z',
    pinnedUntil: '2026-12-28T00:00:00Z',
  },
];
const options = { expectedStatus: 200, cache: 'no-store' };
const path = '/api/v1/communities/' + id;
beforeEach(() => vi.resetAllMocks());
it('native rule numbers retain gaps/ties without renumber; announcements exact scoped ordered dates with minimal projection', () => {
  expect(checkedRules(rules)).toEqual([
    { id: a, number: 2, title: 'Be kind', description: 'Synthetic text' },
    { id: b, number: 7, title: 'Stay on topic', description: '' },
  ]);
  expect(
    checkedRules([
      { ...rules[0], sortOrder: 2 },
      { ...rules[1], sortOrder: 2 },
    ])?.map((x) => x.number),
  ).toEqual([2, 2]);
  expect(checkedAnnouncements(announcements, id)).toEqual([
    { id: b, body: announcements[0]!.body, createdAt: time, pinnedUntil: null },
    {
      id: a,
      body: announcements[1]!.body,
      createdAt: announcements[1]!.createdAt,
      pinnedUntil: announcements[1]!.pinnedUntil,
    },
  ]);
});
it.each([
  null,
  [{ ...rules[0], id: 'bad' }],
  [rules[0], rules[0]],
  [...rules].reverse(),
  [{ ...rules[0], sortOrder: 32768 }],
  [{ ...rules[0], title: '\u2003' }],
  [{ ...rules[0], description: 42 }],
  Array.from({ length: 21 }, () => rules[0]),
])('malformed rules fail as unavailable %j', (raw) => expect(checkedRules(raw)).toBeNull());
it.each([
  null,
  [{ ...announcements[0], communityId: other }],
  [announcements[0], announcements[0]],
  [...announcements].reverse(),
  [{ ...announcements[0], createdAt: '2026-02-30T00:00:00Z' }],
  [{ ...announcements[0], pinnedUntil: 'bad' }],
  [{ ...announcements[0], body: 'x'.repeat(2001) }],
  Array.from({ length: 21 }, () => announcements[0]),
])('malformed announcement receipt fails closed %j', (raw) =>
  expect(checkedAnnouncements(raw, id)).toBeNull(),
);
it('exact owner read and post-read current actor/role, native bounded paths and no other profile reads', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(rules)
    .mockResolvedValueOnce(announcements)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community);
  expect(await readContext(id)).toEqual({
    status: 'ready',
    communityId: id,
    name: community.name,
    manager: { actor: owner, communityId: id, role: 'OWNER', slug: community.slug },
    rules: { status: 'ready', value: checkedRules(rules) },
    announcements: { status: 'ready', value: checkedAnnouncements(announcements, id) },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', options],
    [path, options],
    [path + '/rules', options],
    [path + '/announcements?limit=20', options],
    ['/api/v1/users/me', options],
    [path, options],
  ]);
});
it('moderator may use current management read; ordinary member does not initiate context reads', async () => {
  const moderator = { ...community, ownerId: other, viewerRole: 'MODERATOR' };
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(moderator)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(moderator);
  expect(await readContext(id)).toMatchObject({
    status: 'ready',
    rules: { status: 'ready', value: [] },
    announcements: { status: 'ready', value: [] },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...moderator, viewerRole: 'MEMBER' });
  expect(await readContext(id)).toEqual({ status: 'denied' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('independent denied/unavailable receipts never become fake empty; current actor then role gate rechecked', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockResolvedValueOnce([{ ...announcements[0], communityId: other }])
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community);
  expect(await readContext(id)).toMatchObject({
    status: 'ready',
    rules: { status: 'denied' },
    announcements: { status: 'unavailable' },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(rules)
    .mockResolvedValueOnce(announcements)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await readContext(id)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(rules)
    .mockResolvedValueOnce(announcements)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...community, ownerId: other, viewerRole: 'MEMBER' });
  expect(await readContext(id)).toEqual({ status: 'denied' });
  expect(api).toHaveBeenCalledTimes(6);
});
it('invalid or native missing community does not initiate separate data requests', async () => {
  expect(await readContext('bad')).toEqual({ status: 'missing' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect(await readContext(id)).toEqual({ status: 'missing' });
  expect(api).toHaveBeenCalledTimes(2);
});
