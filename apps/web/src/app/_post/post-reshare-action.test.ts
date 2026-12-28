import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { readOwnReshareProfile, sharePost } from './post-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('../(app)/messages/messaging-actions', () => ({
  sendMessage: vi.fn(),
  checkSentMessage: vi.fn(),
  retryKeyedMessage: vi.fn(),
  readKeyedMessageReplay: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  post = '22222222-2222-4222-8222-222222222222',
  root = '33333333-3333-4333-8333-333333333333',
  created = '44444444-4444-4444-8444-444444444444';
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const target = {
  id: post,
  kind: 'TEXT',
  allowReshare: true,
  state: 'PUBLISHED',
  pendingApproval: false,
};
const repost = {
  id: created,
  kind: 'REPOST',
  authorId: viewer,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  audience: 'PUBLIC',
  originalPost: { id: post, unavailable: false },
};
const options = { audience: 'PRIVATE', originalId: post };
const changed = { ok: false, code: 'RESHARE_SCOPE_CHANGED' },
  unknown = { ok: false, code: 'RESHARE_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());
function preflight(selected = target) {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(selected);
}
it('current exact existing repost receipt may have prior audience; no feed invalidation or replay', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(repost).mockResolvedValueOnce({ userId: viewer });
  expect(await sharePost(post, options, viewer)).toEqual({
    ok: true,
    share: {
      postId: created,
      originalId: post,
      kind: 'REPOST',
      audience: 'PUBLIC',
      archived: false,
    },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', scope);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${post}`, scope);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/posts/${post}/share`, {
    ...scope,
    expectedStatus: 201,
    method: 'POST',
    body: { audience: 'PRIVATE' },
  });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/users/me', scope);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('quote keeps exact immediate parent and normalized text, reports actual narrowed audience', async () => {
  preflight();
  vi.mocked(api)
    .mockResolvedValueOnce({
      ...repost,
      kind: 'QUOTE',
      body: 'Exact\n\nquote',
      audience: 'FRIENDS',
    })
    .mockResolvedValueOnce({ userId: viewer });
  expect(
    await sharePost(post, { ...options, audience: 'PUBLIC', body: '  Exact\n\n\nquote  ' }, viewer),
  ).toMatchObject({ ok: true, share: { kind: 'QUOTE', audience: 'FRIENDS' } });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/posts/${post}/share`, {
    ...scope,
    expectedStatus: 201,
    method: 'POST',
    body: { audience: 'PUBLIC', body: 'Exact\n\nquote' },
  });
});
it('plain collapsed repost verifies native current root, not selected intermediate', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({
      ...target,
      kind: 'REPOST',
      originalPost: { id: root, unavailable: false },
    })
    .mockResolvedValueOnce({ ...repost, originalPost: { id: root, unavailable: false } })
    .mockResolvedValueOnce({ userId: viewer });
  expect(await sharePost(post, { ...options, originalId: root }, viewer)).toMatchObject({
    ok: true,
    share: { originalId: root },
  });
});
it('retired owner cannot post', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: root });
  expect(await sharePost(post, options, viewer)).toEqual(changed);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { ...options, audience: 'UNKNOWN' },
  { ...options, body: ' ' },
  { ...options, originalId: 'invalid' },
])('invalid explicit intent never sends %j', async (input) => {
  expect(await sharePost(post, input, viewer)).toEqual(changed);
  expect(api).not.toHaveBeenCalled();
});
it.each([
  null,
  { ...target, id: root },
  { ...target, allowReshare: false },
  { ...target, kind: 'REPOST', originalPost: { id: root, unavailable: true } },
])('stale native target or withheld root no write %j', async (selected) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(selected);
  expect(await sharePost(post, options, viewer)).toEqual(changed);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  null,
  {},
  { ...repost, originalPost: { id: root, unavailable: false } },
  { ...repost, authorId: root },
  { ...repost, kind: 'QUOTE', body: 'other' },
])('malformed/wrong native mutation receipt review-only %j', async (result) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(result);
  expect(await sharePost(post, options, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  new ApiError(200, undefined, 'Wrong receipt status'),
  new ApiError(403, undefined, 'Denied'),
  new Error('Lost'),
])('unknown or denied native mutation never replayed %j', async (error) => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await sharePost(post, options, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('changed actor after receipt cannot receive old confirmed share', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(repost).mockResolvedValueOnce({ userId: root });
  expect(await sharePost(post, options, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it('exact own profile link only current valid native handle', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer, handle: 'fixture.reader' });
  expect(await readOwnReshareProfile(viewer)).toEqual({
    viewerId: viewer,
    handle: 'fixture.reader',
  });
  vi.mocked(api).mockResolvedValueOnce({ userId: root, handle: 'other.reader' });
  expect(await readOwnReshareProfile(viewer)).toBeNull();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer, handle: '../other' });
  expect(await readOwnReshareProfile(viewer)).toBeNull();
});
