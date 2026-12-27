import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { exactDiscussionPage, confirmedDiscussionPost } from '@/lib/event-discussion-receipt';
import {
  deleteOwnDiscussionEntry,
  loadDiscussionPage,
  postToDiscussion,
  removeDiscussionEntry,
} from './discussion-actions';
import type { PostView } from '@/lib/types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/viewer', () => ({ getViewer: vi.fn() }));
const eventId = '11111111-1111-4111-8111-111111111111',
  viewer = '22222222-2222-4222-8222-222222222222',
  postId = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444',
  cursor = 'synthetic_signed_opaque_cursor',
  next = 'synthetic_next_cursor';
const owner = { userId: viewer },
  event = {
    id: eventId,
    canManage: false,
    viewerRsvp: 'GOING',
    viewerInvited: false,
    state: 'SCHEDULED',
  };
const post: PostView = {
  id: postId,
  authorId: viewer,
  authorHandle: 'fixture',
  authorDisplayName: 'Fixture',
  kind: 'TEXT',
  body: 'Exact\n\nbody',
  audience: 'FRIENDS',
  replySettings: 'EVERYONE',
  allowReshare: false,
  entities: [],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  canReply: true,
  isOwn: true,
  createdAt: '2026-12-25T12:00:00Z',
  pendingApproval: false,
  state: 'PUBLISHED',
};
const scopedPage = { items: [post], nextCursor: null, totalCount: null },
  scope = { ok: false, code: 'DISCUSSION_SCOPE_CHANGED' },
  unknown = { ok: false, code: 'DISCUSSION_WRITE_UNCONFIRMED' },
  read = { expectedStatus: 200, rejectRedirect: true, noRetry: true },
  selectedRead = { ...read, anonymous: false };
beforeEach(() => vi.resetAllMocks());
it('continues short signed page; distinct empty end', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce({ ...scopedPage, nextCursor: next });
  expect(await loadDiscussionPage(eventId, cursor, viewer)).toEqual({
    ok: true,
    page: { ...scopedPage, nextCursor: next },
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    `/api/v1/events/${eventId}/discussion?limit=20&cursor=${cursor}`,
    selectedRead,
  );
  expect(
    exactDiscussionPage({ items: [], nextCursor: null, totalCount: null }, viewer),
  ).not.toBeNull();
});
it.each([
  null,
  {},
  { ...scopedPage, nextCursor: cursor },
  { ...scopedPage, nextCursor: 'bad cursor' },
  { ...scopedPage, totalCount: 0 },
  { ...scopedPage, items: [post, post] },
  { ...scopedPage, items: [{ ...post, isOwn: false }] },
  { ...scopedPage, items: [{ ...post, authorId: other }] },
])('malformed page unavailable %j', (value) =>
  expect(exactDiscussionPage(value, viewer, cursor)).toBeNull(),
);
it('actor mismatch and expired session never retry as anonymous', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await loadDiscussionPage(eventId, cursor, viewer)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(1);
  expect(getViewer).not.toHaveBeenCalled();
  vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'expired' });
  expect(await loadDiscussionPage(eventId, cursor, null)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(1);
});
it('explicit anonymous only', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'anonymous' });
  vi.mocked(api).mockResolvedValueOnce({
    items: [{ ...post, isOwn: false }],
    nextCursor: null,
    totalCount: null,
  });
  expect((await loadDiscussionPage(eventId, cursor, null)).ok).toBe(true);
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/events/${eventId}/discussion?limit=20&cursor=${cursor}`,
    { ...read, anonymous: true },
  );
});
it('current exact normalized participant 201', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(event)
    .mockResolvedValueOnce(post);
  expect(await postToDiscussion(eventId, '  Exact\n\n\nbody  ', viewer)).toEqual({
    ok: true,
    post,
  });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/events/${eventId}/discussion`, {
    method: 'POST',
    body: { body: 'Exact\n\nbody' },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
});
it.each([
  undefined,
  { ...post, isOwn: false },
  { ...post, authorId: other },
  { ...post, body: 'different' },
  { ...post, allowReshare: true },
  { ...post, state: 'SCHEDULED' },
  { ...post, pendingApproval: true },
  { ...post, communityId: other },
])('malformed create uncertain %j', async (bad) => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(event)
    .mockResolvedValueOnce(bad);
  expect(await postToDiscussion(eventId, 'Exact\n\nbody', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('cancelled nonhost forbidden; host remains legitimate', async () => {
  for (const invalid of [
    { ...event, viewerRsvp: 'NOT_GOING' },
    { ...event, state: 'CANCELLED' },
  ]) {
    vi.mocked(api).mockResolvedValueOnce(owner).mockResolvedValueOnce(invalid);
    expect(await postToDiscussion(eventId, 'Exact\n\nbody', viewer)).toEqual(scope);
  }
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce({ ...event, canManage: true, state: 'CANCELLED' })
    .mockResolvedValueOnce(post);
  expect((await postToDiscussion(eventId, 'Exact\n\nbody', viewer)).ok).toBe(true);
  expect(confirmedDiscussionPost(post, viewer, 'Exact\n\nbody')).toBe(true);
});
it('own delete exact originating page and native 204', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(event)
    .mockResolvedValueOnce(scopedPage)
    .mockResolvedValueOnce(undefined);
  expect(await deleteOwnDiscussionEntry(eventId, postId, viewer, cursor)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(
    3,
    `/api/v1/events/${eventId}/discussion?limit=20&cursor=${cursor}`,
    selectedRead,
  );
  expect(api).toHaveBeenNthCalledWith(4, `/api/v1/posts/${postId}`, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
    noRetry: true,
  });
});
it.each([
  { ...scopedPage, items: [] },
  { ...scopedPage, items: [{ ...post, id: other }] },
  { ...scopedPage, items: [{ ...post, isOwn: false, authorId: other }] },
])('missing or different own entry refused %j', async (page) => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(event)
    .mockResolvedValueOnce(page);
  expect(await deleteOwnDiscussionEntry(eventId, postId, viewer, cursor)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(3);
});
it('host remove requires current manager exact row, then native204', async () => {
  vi.mocked(api).mockResolvedValueOnce(owner).mockResolvedValueOnce(event);
  expect(await removeDiscussionEntry(eventId, postId, viewer, cursor)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce({ ...event, canManage: true })
    .mockResolvedValueOnce(scopedPage)
    .mockResolvedValueOnce(undefined);
  expect(await removeDiscussionEntry(eventId, postId, viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(6, `/api/v1/events/${eventId}/discussion/${postId}`, {
    method: 'DELETE',
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
});
it('lost deletion unknown and expired cursor refuses', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(event)
    .mockResolvedValueOnce(scopedPage)
    .mockRejectedValueOnce(new Error('lost'));
  expect(await deleteOwnDiscussionEntry(eventId, postId, viewer, cursor)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(event)
    .mockRejectedValueOnce(new ApiError(400, undefined, 'INVALID_CURSOR'));
  expect(await deleteOwnDiscussionEntry(eventId, postId, viewer, cursor)).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(7);
});
