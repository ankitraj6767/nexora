import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedHostedPage, readHostedEvents } from './history-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  a = '00000000-0000-4000-8000-000000000002',
  b = '00000000-0000-4000-8000-000000000003',
  c = '00000000-0000-4000-8000-000000000004',
  other = '00000000-0000-4000-8000-000000000005';
const time = '2027-01-03T00:30:00.123456Z';
const host = {
  id: c,
  hostId: owner,
  communityId: null,
  pageId: null,
  title: 'Synthetic event',
  visibility: 'PRIVATE',
  state: 'SCHEDULED',
  startsAt: time,
  endsAt: null,
  canManage: true,
  viewerRsvp: 'GOING',
  goingCount: 1,
  interestedCount: 0,
  onlineUrl: 'https://example.test/never-project',
  hostDisplayName: 'Never project',
  locationName: 'Never project',
};
const otherAttended = { ...host, id: b, hostId: other, viewerRsvp: 'INTERESTED' };
const community = { ...host, id: a, communityId: other, visibility: 'COMMUNITY' };
const envelope = {
  items: [host, otherAttended, community],
  nextCursor: 'opaque_next',
  totalCount: null,
  empty: false,
};
const me = { userId: owner, isSelf: true },
  opts = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native current hosted + RSVP mixed rows only exact personal host projection, no identities or join/location', () => {
  expect(checkedHostedPage(envelope, owner)).toEqual({
    items: [
      {
        id: c,
        title: host.title,
        startsAt: time,
        endsAt: null,
        state: 'SCHEDULED',
        visibility: 'PRIVATE',
        goingCount: 1,
        interestedCount: 0,
        canEditText: false,
      },
    ],
    nextCursor: 'opaque_next',
    filtered: 2,
  });
  expect(checkedHostedPage({ ...envelope, items: [otherAttended, community] }, owner)).toEqual({
    items: [],
    nextCursor: 'opaque_next',
    filtered: 2,
  });
  expect(
    checkedHostedPage(
      { ...envelope, items: [{ ...host, title: '\u2000\u3000', state: 'COMPLETED' }] },
      owner,
    )?.items[0]?.title,
  ).toBe('\u2000\u3000');
});
it.each([
  null,
  { ...envelope, items: [host, host] },
  { ...envelope, items: [otherAttended, host] },
  { ...envelope, items: [{ ...otherAttended, viewerRsvp: 'NOT_GOING' }] },
  { ...envelope, items: [{ ...host, canManage: false }] },
  { ...envelope, items: [{ ...host, startsAt: '2027-02-30T00:30:00Z' }] },
  { ...envelope, items: [{ ...host, goingCount: -1 }] },
  { ...envelope, items: [{ ...host, state: 'UNKNOWN' }] },
  { ...envelope, totalCount: 0 },
  { ...envelope, items: [], empty: true },
  { ...envelope, nextCursor: 'invalid cursor' },
])('invalid native receipt %j unavailable', (raw) =>
  expect(checkedHostedPage(raw, owner)).toBeNull(),
);
it('exact owner before/after native own listing, preserve opaque filter-empty continuation', async () => {
  const filtered = { ...envelope, items: [otherAttended, community] };
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(filtered)
    .mockResolvedValueOnce(me);
  expect(await readHostedEvents('opaque_current')).toEqual({
    status: 'ready',
    owner,
    page: { items: [], nextCursor: 'opaque_next', filtered: 2 },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', opts],
    ['/api/v1/events/mine?limit=20&cursor=opaque_current', opts],
    ['/api/v1/users/me', opts],
  ]);
});
it('stale current actor never returns list; invalid query no reads', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(envelope)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await readHostedEvents(undefined)).toEqual({ status: 'unavailable' });
  vi.resetAllMocks();
  expect(await readHostedEvents(['a', 'b'])).toEqual({ status: 'invalid' });
  expect(api).not.toHaveBeenCalled();
});
it('exact native invalid cursor vs unavailable/denied; no fallback or other reads', async () => {
  for (const [status, code, expected] of [
    [400, 'INVALID_CURSOR', 'invalid'],
    [503, 'DEPENDENCY_UNAVAILABLE', 'unavailable'],
    [403, 'FORBIDDEN', 'denied'],
  ] as const) {
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(me)
      .mockRejectedValueOnce(new ApiError(status, { error: { code, message: 'Fixture' } }, ''));
    expect(await readHostedEvents('opaque_current')).toEqual({ status: expected });
    expect(api).toHaveBeenCalledTimes(2);
  }
});

it('only exact supported scheduled offline hosted row enables text editing', () => {
  const editable = { ...host, online: false, onlineUrl: null, createdAt: '2027-01-01T00:00:00Z' };
  expect(checkedHostedPage({ ...envelope, items: [editable] }, owner)?.items[0]?.canEditText).toBe(
    true,
  );
  for (const row of [
    { ...editable, state: 'CANCELLED' },
    { ...editable, state: 'COMPLETED' },
    { ...editable, online: true },
    { ...editable, locationLat: 1 },
  ]) {
    expect(checkedHostedPage({ ...envelope, items: [row] }, owner)?.items[0]?.canEditText).toBe(
      false,
    );
  }
});
