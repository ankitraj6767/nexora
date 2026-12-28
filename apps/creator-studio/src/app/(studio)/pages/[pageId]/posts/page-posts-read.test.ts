import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedPagePosts, readPagePosts } from './page-posts-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001',
  pageId = '00000000-0000-4000-8000-000000000002',
  id = '00000000-0000-4000-8000-000000000003';
const date = '2026-12-26T12:00:00Z';
const page = {
  id: pageId,
  ownerUserId: actor,
  name: 'Synthetic page',
  slug: 'synthetic-page',
  category: 'Business',
  state: 'PUBLISHED',
  verified: false,
  followerCount: 0,
  createdAt: date,
  viewerRole: 'ADMIN',
  canPublish: true,
  viewerFollows: false,
};
const post = {
  id,
  authorPage: { pageId, name: page.name, slug: page.slug, verified: false },
  state: 'PUBLISHED',
  audience: 'PUBLIC',
  pendingApproval: false,
  body: 'Synthetic published page post',
  reactionCount: 1,
  commentCount: 2,
  shareCount: 3,
  createdAt: date,
};
const timeline = { items: [post], nextCursor: null, totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('valid published page post has exact byline not an operator identity', () => {
  expect(checkedPagePosts(timeline, pageId)).toEqual({
    items: [
      {
        id,
        body: post.body,
        reactionCount: 1,
        commentCount: 2,
        shareCount: 3,
        createdAt: date,
        edited: false,
        privacyLabel: 'Reply and reshare settings unavailable.',
        mediaLabel: 'Media summary unavailable.',
      },
    ],
    nextCursor: null,
  });
});
it.each([
  { ...post, authorId: actor },
  { ...post, authorPage: { pageId: actor } },
  { ...post, state: 'SCHEDULED' },
  { ...post, audience: 'PRIVATE' },
  { ...post, pendingApproval: true },
  { ...post, archivedAt: date },
  { ...post, pageUnavailable: true },
  { ...post, commentCount: -1 },
  { ...post, body: 123 },
  { ...post, editedAt: '2026-12-25T00:00:00Z' },
])('rejects a mismatched or nonpublic post', (bad) => {
  expect(checkedPagePosts({ ...timeline, items: [bad] }, pageId)).toBeNull();
});
it('rejects duplicate or out-of-order IDs and exact repeated cursor', () => {
  expect(checkedPagePosts({ ...timeline, items: [post, post] }, pageId)).toBeNull();
  expect(
    checkedPagePosts(
      { ...timeline, items: [post, { ...post, id: actor, createdAt: '2026-12-27T12:00:00Z' }] },
      pageId,
    ),
  ).toBeNull();
  expect(checkedPagePosts({ ...timeline, nextCursor: 'next_123' }, pageId, 'next_123')).toBeNull();
  expect(checkedPagePosts({ ...timeline, items: [], nextCursor: 'next_123' }, pageId)).toEqual({
    items: [],
    nextCursor: 'next_123',
  });
});
it('requires fresh actor and current page role before any signed timeline call', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor, isSelf: true })
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(timeline);
  expect(await readPagePosts(pageId, 'cursor_123')).toMatchObject({
    status: 'ready',
    name: page.name,
  });
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/posts/page/' + pageId + '/page?limit=20&cursor=cursor_123',
    { expectedStatus: 200, cache: 'no-store' },
  );
});
it('no roster role or unpublished page never touches public timeline', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor, isSelf: true })
    .mockResolvedValueOnce({ ...page, ownerUserId: id, viewerRole: null, canPublish: false });
  expect(await readPagePosts(pageId, undefined)).toEqual({ status: 'denied' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.clearAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor, isSelf: true })
    .mockResolvedValueOnce({ ...page, state: 'UNPUBLISHED', canPublish: false });
  expect(await readPagePosts(pageId, undefined)).toEqual({ status: 'unpublished' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('native 403, 400 cursor and malformed receipts stay distinct', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor, isSelf: true })
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect(await readPagePosts(pageId, undefined)).toEqual({ status: 'denied' });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor, isSelf: true })
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(400, undefined, 'Cursor invalid'));
  expect(await readPagePosts(pageId, 'cursor_123')).toEqual({ status: 'cursor-error' });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor, isSelf: true })
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce([]);
  expect(await readPagePosts(pageId, undefined)).toEqual({ status: 'unavailable' });
});

it('native nullable or omitted caption valid on page media/poll, exact privacy/place/poll projection omits identities and coordinates', () => {
  const poll = {
    id: actor,
    question: 'Synthetic question',
    multipleChoice: false,
    closesAt: '2026-12-27T00:00:00Z',
    closed: false,
    totalVotes: 2,
    resultsVisible: false,
    canVote: true,
    viewerOptionIds: [],
    options: [
      { id: actor, label: 'First' },
      { id: id, label: 'Second' },
    ],
  };
  const current = {
    ...post,
    body: null,
    kind: 'POLL',
    media: [],
    poll,
    replySettings: 'FRIENDS',
    allowReshare: false,
    location: { name: 'Synthetic place', lat: 12.123, lon: 34.456 },
  };
  const parsed = checkedPagePosts({ ...timeline, items: [current] }, pageId)?.items[0];
  expect(parsed?.body).toBe('');
  expect(parsed?.mediaLabel).toBe('No media returned.');
  expect(parsed?.poll).toMatchObject({
    status: 'ready',
    summary: { totalVotes: 2, options: [{ label: 'First' }, { label: 'Second' }] },
  });
  expect(parsed?.privacyLabel).toContain('Legacy account-relationship setting');
  expect(parsed?.placeLabel).toBe('Place: Synthetic place');
  expect(parsed).not.toHaveProperty('authorId');
  expect(parsed).not.toHaveProperty('location');
  expect(JSON.stringify(parsed)).not.toContain('12.123');
  expect(JSON.stringify(parsed?.poll)).not.toContain(actor);
  expect(
    checkedPagePosts({ ...timeline, items: [{ ...post, body: undefined, kind: 'IMAGE' }] }, pageId)
      ?.items[0]?.body,
  ).toBe('');
  expect(
    checkedPagePosts(
      {
        ...timeline,
        items: [
          {
            ...current,
            poll: {
              ...poll,
              options: [
                { id: actor, label: 'First', voteCount: 0 },
                { id, label: 'Second' },
              ],
            },
          },
        ],
      },
      pageId,
    )?.items[0]?.poll,
  ).toEqual({ status: 'unavailable' });
});
