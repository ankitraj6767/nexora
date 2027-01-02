import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { publishTextStory, checkStoryOwner } from './actions';
import { storyBody, checkedStory, sameCreatedStory, type StoryDraft } from './receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const me = { userId: owner, isSelf: true };
const draft = { textBody: '  Synthetic plain text  ', audience: 'FRIENDS' } as const;
const body = storyBody(draft)!;
const raw = {
  id,
  authorId: owner,
  kind: 'TEXT',
  textBody: body.textBody,
  audience: body.audience,
  media: null,
  background: null,
  stickers: [],
  archivedAt: null,
  viewerHasViewed: true,
  viewCount: 0,
  reactionCount: 0,
  viewerReaction: null,
  createdAt: '2027-01-02T00:30:00.123456789Z',
  expiresAt: '2027-01-03T00:30:00.123456789Z',
};
const durable = {
  ...raw,
  viewCount: 2,
  reactionCount: 1,
  createdAt: '2027-01-02T00:30:00.123457Z',
  expiresAt: '2027-01-03T00:30:00.123457Z',
};
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
function current() {
  return vi.mocked(api).mockResolvedValueOnce(me);
}
it('native exact text POST201 noRetry and independent current own ID read, exact persisted conversion only', async () => {
  current()
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(durable)
    .mockResolvedValueOnce(me);
  expect(await publishTextStory(owner, draft)).toEqual({
    saved: { id, createdAt: durable.createdAt, expiresAt: durable.expiresAt },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [
      '/api/v1/stories',
      {
        method: 'POST',
        body: { kind: 'TEXT', textBody: 'Synthetic plain text', audience: 'FRIENDS' },
        expectedStatus: 201,
        noRetry: true,
      },
    ],
    ['/api/v1/users/me', read],
    ['/api/v1/stories/' + id, read],
    ['/api/v1/users/me', read],
  ]);
});
it('native Java trim/isBlank and UTF16 limits, explicit four audiences only', async () => {
  for (const audience of ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'] as const)
    expect(storyBody({ textBody: 'Text', audience })?.audience).toBe(audience);
  expect(storyBody({ textBody: ' \u00a0 ', audience: 'PUBLIC' })?.textBody).toBe('\u00a0');
  expect(storyBody({ textBody: '😀'.repeat(250), audience: 'PUBLIC' })).not.toBeNull();
  for (const invalid of [
    { ...draft, audience: '' },
    { ...draft, audience: 'PRIVATE' },
    { ...draft, textBody: '\u2000\u3000' },
    { ...draft, textBody: ' ' },
    { ...draft, textBody: '😀'.repeat(251) },
  ]) {
    expect((await publishTextStory(owner, invalid as StoryDraft)).error).toContain(
      'choose an audience',
    );
  }
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { authorId: other },
  { id: 'wrong' },
  { kind: 'PHOTO' },
  { textBody: 'Other' },
  { audience: 'PUBLIC' },
  { media: {} },
  { background: 'Other' },
  { stickers: [{}] },
  { archivedAt: '2027-01-04T00:00:00Z' },
  { viewerHasViewed: false },
  { viewCount: 1 },
  { reactionCount: 1 },
  { viewerReaction: 'LIKE' },
  { createdAt: 'invalid' },
  { expiresAt: raw.createdAt },
])('wrong native create receipt %j remains unknown', async (delta) => {
  current().mockResolvedValueOnce({ ...raw, ...delta });
  expect((await publishTextStory(owner, draft)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...durable, id: other },
  { ...durable, authorId: other },
  { ...durable, textBody: 'Wrong' },
  { ...durable, viewCount: -1 },
  { ...durable, createdAt: '2027-01-02T00:30:00.123456Z' },
  { ...durable, expiresAt: '2027-01-03T00:30:00.123458Z' },
  new ApiError(403, undefined, 'Unavailable'),
])('independent wrong durable receipt or rejection never reopens draft', async (reply) => {
  const m = current().mockResolvedValueOnce(raw).mockResolvedValueOnce(me);
  if (reply instanceof Error) m.mockRejectedValueOnce(reply);
  else m.mockResolvedValueOnce(reply);
  const actual = await publishTextStory(owner, draft);
  expect(actual.check).toBe(true);
  expect(actual.saved).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(4);
});
it('owner changed before write or before durable read, no unscoped read or replay', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await publishTextStory(owner, draft)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  current().mockResolvedValueOnce(raw).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await publishTextStory(owner, draft)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  current()
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(durable)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await publishTextStory(owner, draft)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(5);
});
it('exact native 403 remains known denial, transport unknown locked; review only exact own current receipt', async () => {
  current().mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect((await publishTextStory(owner, draft)).check).toBeUndefined();
  vi.resetAllMocks();
  current().mockRejectedValueOnce(new TypeError('Unknown'));
  expect((await publishTextStory(owner, draft)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  current();
  expect(await checkStoryOwner(owner)).toBe(true);
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await checkStoryOwner(owner)).toBe(false);
  expect(api).toHaveBeenCalledTimes(4);
});
it('exact timestamp rollover canonicalization and adjacent microsecond rejection', () => {
  const first = checkedStory(
    {
      ...raw,
      createdAt: '2027-01-02T00:30:00.999999999Z',
      expiresAt: '2027-01-03T00:30:00.999999999Z',
    },
    owner,
    body,
    true,
  )!;
  const second = checkedStory(
    { ...durable, createdAt: '2027-01-02T00:30:01Z', expiresAt: '2027-01-03T00:30:01Z' },
    owner,
    body,
    false,
  )!;
  expect(sameCreatedStory(first, second)).toBe(true);
  expect(sameCreatedStory(first, { ...second, expiresAt: '2027-01-03T00:30:01.000001Z' })).toBe(
    false,
  );
});
