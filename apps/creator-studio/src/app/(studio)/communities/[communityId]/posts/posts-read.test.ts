import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedCommunityPosts, readCommunityPosts } from './posts-read';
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
const post = {
  id: b,
  communityId: id,
  state: 'PUBLISHED',
  pendingApproval: false,
  kind: 'TEXT',
  body: 'Synthetic post',
  reactionCount: 2,
  commentCount: 0,
  shareCount: 1,
  createdAt: time,
  editedAt: null,
  scheduledFor: null,
  archivedAt: null,
  media: [
    {
      id: other,
      kind: 'IMAGE',
      status: 'READY',
      renditions: [{ url: 'https://example.test/withheld' }],
    },
  ],
  authorId: other,
  authorDisplayName: 'Never project',
  location: { latitude: 23, longitude: 45 },
  originalPost: { body: 'No nested hydration' },
};
const post2 = { ...post, id: a, body: null, media: [], editedAt: '2027-01-03T00:30:01Z' };
const envelope = {
  items: [post, post2],
  nextCursor: 'opaque_next',
  totalCount: null,
  empty: false,
};
const end = { items: [], nextCursor: null, totalCount: null, empty: true },
  options = { expectedStatus: 200, cache: 'no-store' },
  path = '/api/v1/communities/' + id;
beforeEach(() => vi.resetAllMocks());
it('native sparse nonterminal visible receipt and minimal projection with exact tie order', () => {
  expect(checkedCommunityPosts(envelope, id)).toEqual({
    nextCursor: 'opaque_next',
    items: [
      {
        id: b,
        body: post.body,
        createdAt: time,
        edited: false,
        reactionCount: 2,
        commentCount: 0,
        shareCount: 1,
        mediaLabel: 'Media returned: 1 · Ready: 1',
      },
      {
        id: a,
        body: '',
        createdAt: time,
        edited: true,
        reactionCount: 2,
        commentCount: 0,
        shareCount: 1,
        mediaLabel: 'No media returned.',
      },
    ],
  });
  expect(checkedCommunityPosts(end, id)).toEqual({ items: [], nextCursor: null });
});
it.each([
  null,
  { ...envelope, items: [post, post] },
  { ...envelope, items: [post2, post] },
  { ...envelope, items: [{ ...post, communityId: other }] },
  { ...envelope, items: [{ ...post, state: 'PENDING_APPROVAL' }] },
  { ...envelope, items: [{ ...post, pendingApproval: true }] },
  { ...envelope, items: [{ ...post, archivedAt: time }] },
  { ...envelope, items: [{ ...post, scheduledFor: time }] },
  { ...envelope, items: [{ ...post, createdAt: '2027-02-30T00:30:00Z' }] },
  { ...envelope, items: [{ ...post, editedAt: '2027-01-01T00:00:00Z' }] },
  { ...envelope, items: [{ ...post, reactionCount: -1 }] },
  { ...envelope, items: [{ ...post, commentCount: 2147483648 }] },
  { ...envelope, items: Array.from({ length: 21 }, () => post) },
  { ...envelope, totalCount: 0 },
  { ...envelope, empty: true },
  { ...envelope, nextCursor: 'bad cursor' },
  { ...end, nextCursor: 'opaque_next' },
])('malformed native receipt is unavailable %j', (raw) =>
  expect(checkedCommunityPosts(raw, id)).toBeNull(),
);
it('repeated cursor cannot be a next page', () =>
  expect(checkedCommunityPosts(envelope, id, 'opaque_next')).toBeNull());
it.each(['', ['one', 'two'], 'bad cursor', 'valid\n', 'a'.repeat(2049)])(
  'malformed query never silently reads first page',
  async (cursor) => {
    expect(await readCommunityPosts(id, cursor)).toEqual({ status: 'cursor-error' });
    expect(api).not.toHaveBeenCalled();
  },
);
it('exact current owner, opaque requested cursor and one signed native timeline read, no hydration', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(envelope)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community);
  expect(await readCommunityPosts(id, 'opaque_current')).toEqual({
    status: 'ready',
    communityId: id,
    name: community.name,
    timeline: checkedCommunityPosts(envelope, id, 'opaque_current'),
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', options],
    [path, options],
    ['/api/v1/posts/community/' + id + '/page?limit=20&cursor=opaque_current', options],
    ['/api/v1/users/me', options],
    [path, options],
  ]);
});
it('moderator gets genuine empty terminal, normal member denied before timeline read', async () => {
  const moderator = { ...community, ownerId: other, viewerRole: 'MODERATOR' };
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(moderator)
    .mockResolvedValueOnce(end)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(moderator);
  expect(await readCommunityPosts(id, undefined)).toMatchObject({
    status: 'ready',
    timeline: { items: [], nextCursor: null },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...moderator, viewerRole: 'MEMBER' });
  expect(await readCommunityPosts(id, undefined)).toEqual({ status: 'denied' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('retire changed actor or content-reader state; no stale rows displayed', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(envelope)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await readCommunityPosts(id, undefined)).toEqual({ status: 'unavailable' });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(envelope)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...community, canRead: false });
  expect(await readCommunityPosts(id, undefined)).toEqual({ status: 'denied' });
});
it('exact native invalid cursor restart vs bounded503 transient same-cursor retry, no legacy fallback', async () => {
  for (const [status, code, expected] of [
    [400, 'INVALID_CURSOR', 'cursor-error'],
    [400, 'VALIDATION_FAILED', 'unavailable'],
    [503, 'DEPENDENCY_UNAVAILABLE', 'unavailable'],
    [403, 'FORBIDDEN', 'denied'],
    [404, 'COMMUNITY_NOT_FOUND', 'missing'],
  ] as const) {
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(me)
      .mockResolvedValueOnce(community)
      .mockRejectedValueOnce(new ApiError(status, { error: { code, message: 'Fixture' } }, ''));
    expect(await readCommunityPosts(id, 'opaque_current')).toEqual({ status: expected });
    expect(api).toHaveBeenCalledTimes(3);
    expect(api).toHaveBeenNthCalledWith(
      3,
      '/api/v1/posts/community/' + id + '/page?limit=20&cursor=opaque_current',
      options,
    );
  }
});

it('authorized native poll retains withheld counts and never copies option IDs or vote selections', () => {
  const poll = {
    id: other,
    question: 'Synthetic question',
    multipleChoice: false,
    closesAt: '2027-01-04T12:00:00Z',
    closed: false,
    totalVotes: 2,
    resultsVisible: false,
    canVote: true,
    viewerOptionIds: [],
    options: [
      { id: a, label: 'First', voteCount: null },
      { id: b, label: 'Second' },
    ],
  };
  const projected = checkedCommunityPosts(
    { ...envelope, items: [{ ...post, kind: 'POLL', body: null, poll }] },
    id,
  );
  expect(projected?.items[0]?.poll).toEqual({
    status: 'ready',
    summary: {
      question: 'Synthetic question',
      multipleChoice: false,
      closesAt: poll.closesAt,
      closed: false,
      totalVotes: 2,
      resultsVisible: false,
      options: [{ label: 'First' }, { label: 'Second' }],
    },
  });
});
