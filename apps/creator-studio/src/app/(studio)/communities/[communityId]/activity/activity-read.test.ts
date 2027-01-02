import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedLog,
  checkedRoster,
  readActivity,
  logBoundary,
  activityHref,
  olderLog,
} from './activity-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const entry = '00000000-0000-4000-8000-000000000004';
const date = '2026-12-26T00:00:00.123456Z';
const community = {
  id,
  ownerId: actor,
  name: 'Synthetic community',
  slug: 'synthetic-community',
  visibility: 'PRIVATE',
  viewerRole: 'OWNER',
  memberCount: 2,
  postCount: 0,
  approvalRequired: true,
  postApprovalRequired: true,
  viewerBanned: false,
  viewerRequestPending: false,
  canRead: true,
  quarantined: false,
  createdAt: date,
};
const me = { userId: actor, isSelf: true };
const log = {
  id: entry,
  actorId: actor,
  action: 'JOIN_REQUEST_DENIED',
  targetType: 'JOIN_REQUEST',
  targetId: other,
  reason: 'Synthetic moderator note',
  createdAt: date,
};
const member = { userId: other, role: 'MEMBER', joinedAt: date, displayName: 'Synthetic member' };
const read = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native exact current self role then independent permitted log and roster, no profile hydration', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([log])
    .mockResolvedValueOnce({ items: [member], nextCursor: 'next_cursor', totalCount: 10 });
  expect(await readActivity(id, undefined, undefined, undefined)).toEqual({
    status: 'ready',
    communityId: id,
    name: community.name,
    log: { status: 'ready', value: [log] },
    roster: { status: 'ready', value: { items: [member], nextCursor: 'next_cursor' } },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/communities/' + id, read);
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/communities/' + id + '/moderation-log?limit=20',
    read,
  );
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/communities/' + id + '/members?limit=20', read);
});
it('native member/different community/malformed self cannot read moderator activity', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: other, isSelf: true })
    .mockResolvedValueOnce({ ...community, viewerRole: 'MEMBER' });
  expect(await readActivity(id, undefined, undefined, undefined)).toEqual({ status: 'denied' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...community, id: other });
  expect(await readActivity(id, undefined, undefined, undefined)).toEqual({
    status: 'unavailable',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...log, id: 'bad' },
  { ...log, actorId: 'bad' },
  { ...log, targetType: 'MEMBER' },
  { ...log, targetId: 'bad' },
  { ...log, action: 'UNKNOWN' },
  { ...log, reason: 'x'.repeat(501) },
  { ...log, createdAt: '2026-02-30T00:00:00Z' },
  { ...log, action: 'SETTINGS_UPDATED', targetType: 'COMMUNITY', targetId: other },
])('corrupt exact log scope or action %j', (row) => expect(checkedLog([row], id, null)).toBeNull());
it('real optional missing target remains explicitly absent; known community target exact', () => {
  const absent = { ...log, targetId: null, targetType: null };
  expect(checkedLog([absent], id, null)).toEqual([
    { id: entry, actorId: actor, action: log.action, reason: log.reason, createdAt: date },
  ]);
  expect(
    checkedLog(
      [{ ...log, action: 'SETTINGS_UPDATED', targetType: 'COMMUNITY', targetId: id }],
      id,
      null,
    ),
  ).toHaveLength(1);
  expect(checkedLog([{ ...log, targetId: null }], id, null)).toBeNull();
});
it('exact newest-first log keyset and tie, no repeated boundary row', () => {
  const next = { ...log, id: other };
  expect(checkedLog([log, next], id, null)).toHaveLength(2);
  expect(checkedLog([next, log], id, null)).toBeNull();
  expect(checkedLog([log], id, { id: entry, createdAt: date })).toBeNull();
  expect(checkedLog([next], id, { id: entry, createdAt: date })).toHaveLength(1);
});
it('current roster owner/member exact, private withheld names optional, duplicates/order mismatch unavailable', () => {
  const owner = { userId: actor, role: 'OWNER', joinedAt: date };
  expect(checkedRoster({ items: [member, owner] }, actor, actor, 'OWNER')?.items).toEqual([
    member,
    owner,
  ]);
  expect(checkedRoster({ items: [owner, member] }, actor, actor, 'OWNER')).toBeNull();
  expect(
    checkedRoster({ items: [{ ...owner, role: 'MODERATOR' }] }, actor, actor, 'OWNER'),
  ).toBeNull();
  expect(
    checkedRoster({ items: [{ ...member, role: 'OWNER' }] }, actor, actor, 'OWNER'),
  ).toBeNull();
  expect(checkedRoster({ items: [member, member] }, actor, actor, 'OWNER')).toBeNull();
  expect(
    checkedRoster({ items: [], nextCursor: 'next_cursor', totalCount: 10 }, actor, actor, 'OWNER'),
  ).toEqual({ items: [], nextCursor: 'next_cursor' });
});
it('exact independent native before/beforeId and signed roster cursor, malformed half never restarts', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([{ ...log, id: other }])
    .mockResolvedValueOnce({ items: [member], nextCursor: 'later_cursor' });
  expect(await readActivity(id, 'current_cursor', date, entry)).toMatchObject({
    status: 'ready',
    log: { status: 'ready' },
    roster: { status: 'ready' },
  });
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/communities/' +
      id +
      '/moderation-log?limit=20&before=' +
      encodeURIComponent(date) +
      '&beforeId=' +
      entry,
    read,
  );
  expect(api).toHaveBeenNthCalledWith(
    4,
    '/api/v1/communities/' + id + '/members?limit=20&cursor=current_cursor',
    read,
  );
  expect(activityHref(id, 'current_cursor', logBoundary(date, entry))).toContain(
    'rosterCursor=current_cursor&before=' + encodeURIComponent(date) + '&beforeId=' + entry,
  );
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce(me).mockResolvedValueOnce(community);
  expect(await readActivity(id, 'bad/path', date, undefined)).toMatchObject({
    status: 'ready',
    log: { status: 'unavailable' },
    roster: { status: 'unavailable' },
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('native denial, malformed/repeated receipt and actual filtered roster empty independent', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    )
    .mockResolvedValueOnce({ items: [], nextCursor: 'same_cursor' });
  expect(await readActivity(id, 'same_cursor', undefined, undefined)).toMatchObject({
    status: 'ready',
    log: { status: 'denied' },
    roster: { status: 'unavailable' },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ items: [], nextCursor: 'later_cursor' });
  expect(await readActivity(id, undefined, undefined, undefined)).toMatchObject({
    status: 'ready',
    log: { status: 'ready', value: [] },
    roster: { status: 'ready', value: { items: [], nextCursor: 'later_cursor' } },
  });
});
it('full actual bare log page offers older boundary, short page no invented continuation', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...log,
    id: `00000000-0000-4000-8000-${String(100 - i).padStart(12, '0')}`,
    action: 'JOIN_REQUEST_DENIED' as const,
    targetType: 'JOIN_REQUEST' as const,
  }));
  expect(olderLog(rows)).toEqual({ id: rows.at(-1)?.id, createdAt: date });
  expect(olderLog(rows.slice(0, 19))).toBeNull();
});

it('activity heading receives a display-only slug fallback for valid visually blank name', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...community, name: '\u00A0' })
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ items: [] });
  expect(await readActivity(id, undefined, undefined, undefined)).toMatchObject({
    status: 'ready',
    name: `c/${community.slug}`,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
