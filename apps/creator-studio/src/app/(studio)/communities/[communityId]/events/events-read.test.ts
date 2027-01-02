import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedEvents, readCommunityEvents } from './events-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003',
  a = '00000000-0000-4000-8000-000000000004',
  b = '00000000-0000-4000-8000-000000000005';
const time = '2027-01-03T00:30:00.123456Z';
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
  createdAt: '2027-01-01T00:00:00Z',
};
const me = { userId: owner, isSelf: true };
const event = {
  id: a,
  communityId: id,
  title: 'Synthetic event',
  visibility: 'COMMUNITY',
  state: 'SCHEDULED',
  startsAt: time,
  endsAt: '2027-01-03T01:30:00Z',
  goingCount: 2,
  interestedCount: 0,
  onlineUrl: 'https://example.test/withheld',
  hostId: other,
  cohostIds: [other],
  locationLat: 23,
  locationLon: 45,
  locationName: 'Never project',
  canManage: true,
};
const event2 = { ...event, id: b, title: 'Second visible event', endsAt: null, goingCount: 0 };
const options = { expectedStatus: 200, cache: 'no-store' },
  path = '/api/v1/communities/' + id;
beforeEach(() => vi.resetAllMocks());
it('projects only visible bounded exact metadata in native full timestamp/id order', () => {
  expect(checkedEvents([event, event2], id)).toEqual([
    {
      id: a,
      title: event.title,
      visibility: 'COMMUNITY',
      startsAt: time,
      endsAt: event.endsAt,
      goingCount: 2,
      interestedCount: 0,
    },
    {
      id: b,
      title: event2.title,
      visibility: 'COMMUNITY',
      startsAt: time,
      endsAt: null,
      goingCount: 0,
      interestedCount: 0,
    },
  ]);
  expect(checkedEvents([{ ...event, title: '\u00a0' }], id)?.[0]?.title).toBe('\u00a0');
  expect(checkedEvents([{ ...event, title: '\u2000\u3000' }], id)?.[0]?.title).toBe('\u2000\u3000');
  expect(checkedEvents([], id)).toEqual([]);
});
it.each([
  null,
  [{ ...event, communityId: other }],
  [event, event],
  [event2, event],
  [{ ...event, state: 'CANCELLED' }],
  [{ ...event, visibility: 'UNKNOWN' }],
  [{ ...event, startsAt: '2027-02-30T00:00:00Z' }],
  [{ ...event, endsAt: time }],
  [{ ...event, goingCount: -1 }],
  [{ ...event, interestedCount: 2147483648 }],
  [{ ...event, title: 'x'.repeat(161) }],
  Array.from({ length: 51 }, () => event),
])('malformed native receipt unavailable %j', (raw) => {
  expect(checkedEvents(raw, id)).toBeNull();
});
it('exact current owner and returned community rechecked after one ordinary event read', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([event, event2])
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community);
  expect(await readCommunityEvents(id)).toEqual({
    status: 'ready',
    communityId: id,
    name: community.name,
    events: checkedEvents([event, event2], id),
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', options],
    [path, options],
    [path + '/events', options],
    ['/api/v1/users/me', options],
    [path, options],
  ]);
});
it('current moderator receives native empty without inferred full inventory', async () => {
  const moderator = { ...community, ownerId: other, viewerRole: 'MODERATOR' };
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(moderator)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(moderator);
  expect(await readCommunityEvents(id)).toMatchObject({ status: 'ready', events: [] });
});
it.each([{ ownerId: other, viewerRole: 'MEMBER' }, { canRead: false }])(
  'current role or read gate does not initiate events read',
  async (patch) => {
    vi.mocked(api)
      .mockResolvedValueOnce(me)
      .mockResolvedValueOnce({ ...community, ...patch });
    expect(await readCommunityEvents(id)).toEqual({ status: 'denied' });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('retired current actor and role/visibility change never return stale visible events', async () => {
  const patches = [{ ownerId: other, viewerRole: 'MEMBER' }, { visibility: 'PUBLIC' }];
  for (const patch of patches) {
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(me)
      .mockResolvedValueOnce(community)
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce(me)
      .mockResolvedValueOnce({ ...community, ...patch });
    expect(await readCommunityEvents(id)).toEqual({
      status: patch.viewerRole ? 'denied' : 'unavailable',
    });
    expect(api).toHaveBeenCalledTimes(5);
  }
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([event])
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await readCommunityEvents(id)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(4);
});
it('denied, missing and malformed/unavailable are distinct from native empty', async () => {
  for (const [status, expected] of [
    [403, 'denied'],
    [404, 'missing'],
    [503, 'unavailable'],
  ] as const) {
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(me)
      .mockResolvedValueOnce(community)
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Fixture'));
    expect(await readCommunityEvents(id)).toEqual({ status: expected });
    expect(api).toHaveBeenCalledTimes(3);
  }
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([{ ...event, communityId: other }]);
  expect(await readCommunityEvents(id)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  expect(await readCommunityEvents('bad')).toEqual({ status: 'missing' });
  expect(api).not.toHaveBeenCalled();
});
