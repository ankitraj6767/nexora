import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedCommunity,
  checkedJoinQueue,
  checkedHeldQueue,
  readCommunity,
} from './community-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const request = '00000000-0000-4000-8000-000000000004';
const post = '00000000-0000-4000-8000-000000000005';
const date = '2026-12-26T00:00:00Z';
const me = { userId: owner, isSelf: true };
const read = { expectedStatus: 200, cache: 'no-store' };
const community = {
  id,
  ownerId: owner,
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
const join = {
  id: request,
  communityId: id,
  userId: other,
  handle: 'fixture',
  displayName: 'Synthetic applicant',
  message: 'Synthetic message',
  state: 'PENDING',
  decidedBy: null,
  decidedAt: null,
  createdAt: date,
};
const held = {
  id: post,
  communityId: id,
  authorId: other,
  authorHandle: 'fixture',
  authorDisplayName: 'Synthetic author',
  body: 'Synthetic held body',
  state: 'PENDING_APPROVAL',
  pendingApproval: true,
  isOwn: false,
  createdAt: date,
  authorPage: null,
  scheduledFor: null,
  archivedAt: null,
};
beforeEach(() => vi.resetAllMocks());
it('native current role and exact targeted oldest queue, no invented actor/author fields', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce({ items: [join], nextCursor: 'next_cursor' })
    .mockResolvedValueOnce([held]);
  expect(await readCommunity(id)).toMatchObject({
    status: 'ready',
    community: {
      id,
      viewerRole: 'OWNER',
      presentation: {
        id,
        ownerId: owner,
        slug: community.slug,
        values: { name: community.name, description: '', category: '' },
      },
    },
    requests: {
      status: 'ready',
      value: {
        items: [{ id: request, userId: other, message: join.message }],
        nextCursor: 'next_cursor',
      },
    },
    pending: { status: 'ready', value: [{ id: post, authorId: other, body: held.body }] },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/communities/' + id, read);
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
});
it.each([
  { ...community, id: other },
  { ...community, ownerId: other },
  { ...community, viewerRole: 'MODERATOR' },
  { ...community, viewerRole: 'ADMIN' },
  { ...community, viewerBanned: true },
  { ...community, viewerRequestPending: true },
  { ...community, memberCount: -1 },
  { ...community, postApprovalRequired: 'true' },
  { ...community, createdAt: '2026-02-30T00:00:00Z' },
])('wrong route, owner or role/count cannot expose controls %j', (raw) =>
  expect(checkedCommunity(raw, id, owner)).toBeNull(),
);
it('exact native moderator allowed; member denied management and no private queue request', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: other, isSelf: true })
    .mockResolvedValueOnce({ ...community, viewerRole: 'MODERATOR' })
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce([]);
  expect(await readCommunity(id)).toMatchObject({
    status: 'ready',
    community: { viewerRole: 'MODERATOR' },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: other, isSelf: true })
    .mockResolvedValueOnce({ ...community, viewerRole: 'MEMBER' });
  expect(await readCommunity(id)).toEqual({ status: 'denied' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...join, communityId: other },
  { ...join, userId: 'unknown' },
  { ...join, state: 'APPROVED' },
  { ...join, decidedBy: owner },
  { ...join, decidedAt: date },
  { ...join, message: 42 },
])('corrupt applicant row cannot enable a moderation control %j', (row) =>
  expect(checkedJoinQueue({ items: [row] }, id)).toBeNull(),
);
it('oldest exact join order and distinct applicant/ID, filtered empty with continuation valid', () => {
  const next = { ...join, id: post, userId: owner, createdAt: '2026-12-26T00:00:00.000001Z' };
  expect(checkedJoinQueue({ items: [join, next] }, id)?.items).toHaveLength(2);
  expect(checkedJoinQueue({ items: [next, join] }, id)).toBeNull();
  expect(checkedJoinQueue({ items: [join, { ...next, userId: other }] }, id)).toBeNull();
  expect(checkedJoinQueue({ items: [], nextCursor: 'next_cursor', totalCount: 12 }, id)).toEqual({
    items: [],
    nextCursor: 'next_cursor',
  });
  expect(checkedJoinQueue({ items: [], nextCursor: 'bad/path' }, id)).toBeNull();
});
it.each([
  { ...held, communityId: other },
  { ...held, state: 'PUBLISHED' },
  { ...held, pendingApproval: false },
  { ...held, authorPage: { pageId: other } },
  { ...held, authorId: null },
  { ...held, isOwn: true },
  { ...held, scheduledFor: date },
  { ...held, archivedAt: date },
  { ...held, body: 42 },
])('corrupt held row cannot enable a moderation control %j', (row) =>
  expect(checkedHeldQueue([row], id, owner)).toBeNull(),
);
it('held actual equal timestamp legal with unspecified tie, own held author matches actual, null body valid', () => {
  const next = { ...held, id: request, authorId: owner, isOwn: true, body: null };
  expect(checkedHeldQueue([held, next], id, owner)).toHaveLength(2);
  expect(checkedHeldQueue([next, held], id, owner)).toHaveLength(2);
  expect(checkedHeldQueue([held, held], id, owner)).toBeNull();
  expect(
    checkedHeldQueue([{ ...held, createdAt: '2026-12-26T00:00:00.000001Z' }, next], id, owner),
  ).toBeNull();
});
it('missing/denied/unknown target separate, native queue denial independent of other ready queue', async () => {
  expect(await readCommunity('bad')).toEqual({ status: 'missing' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Missing' } }, ''),
    );
  expect(await readCommunity(id)).toEqual({ status: 'missing' });
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...community, id: other });
  expect(await readCommunity(id)).toEqual({ status: 'unavailable' });
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    )
    .mockResolvedValueOnce([held]);
  expect(await readCommunity(id)).toMatchObject({
    status: 'ready',
    requests: { status: 'denied' },
    pending: { status: 'ready' },
  });
});
it('ambiguous raw responses become unavailable, never an empty queue', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce({ items: [{}] })
    .mockResolvedValueOnce([{}]);
  expect(await readCommunity(id)).toMatchObject({
    status: 'ready',
    requests: { status: 'unavailable' },
    pending: { status: 'unavailable' },
  });
});

it('native signed join cursor scoped to exact route, repeated/invalid/stale never empty; held independent', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce({ items: [join], nextCursor: 'later_cursor' })
    .mockResolvedValueOnce([held]);
  expect(await readCommunity(id, 'current_cursor')).toMatchObject({
    requests: { status: 'ready' },
    pending: { status: 'ready' },
  });
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/communities/' + id + '/join-requests?limit=50&cursor=current_cursor',
    read,
  );
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([held]);
  expect(await readCommunity(id, 'bad/path')).toMatchObject({
    requests: { status: 'unavailable' },
    pending: { status: 'ready' },
  });
  expect(api).toHaveBeenCalledTimes(3);
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/posts/community/' + id + '/pending?limit=50',
    read,
  );
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce({ items: [], nextCursor: 'same_cursor' })
    .mockResolvedValueOnce([]);
  expect(await readCommunity(id, 'same_cursor')).toMatchObject({
    requests: { status: 'unavailable' },
    pending: { status: 'ready' },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Expired' } }, ''),
    )
    .mockResolvedValueOnce([]);
  expect(await readCommunity(id, 'stale_cursor')).toMatchObject({
    requests: { status: 'unavailable' },
    pending: { status: 'ready' },
  });
});

it('malformed optional presentation never enables owner editor but preserves existing moderation queues', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...community, description: 42 })
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce([]);
  const result = await readCommunity(id);
  expect(result.status).toBe('ready');
  if (result.status === 'ready') {
    expect(result.community.presentation).toBeUndefined();
    expect(result.requests.status).toBe('ready');
    expect(result.pending.status).toBe('ready');
  }
  expect(api).toHaveBeenCalledTimes(4);
});

it('native nonbreaking-only name remains exact in owner and header receipt; Java blank fails', () => {
  const name = '\u00A0';
  expect(checkedCommunity({ ...community, name }, id, owner)).toMatchObject({
    name,
    presentation: { values: { name } },
  });
  expect(checkedCommunity({ ...community, name: '\u2003\u3000' }, id, owner)).toBeNull();
});
