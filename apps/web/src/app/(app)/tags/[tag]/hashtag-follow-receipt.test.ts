import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { tagReadScope } from '@/lib/tag-page';
import { setHashtagFollow } from './hashtag-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  tag = 'fixturetag';
const changed = { ok: false, code: 'TAG_SCOPE_CHANGED' },
  unknown = { ok: false, code: 'TAG_FOLLOW_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());
function preflight(following = false) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ tag, following, postCount: 0 });
}
it.each([true, false])('exact current native desired state %s', async (follow) => {
  preflight(!follow);
  vi.mocked(api)
    .mockResolvedValueOnce({ tag, following: follow })
    .mockResolvedValueOnce({ userId: viewer });
  expect(await setHashtagFollow(tag, follow, viewer)).toEqual({ ok: true, tag, following: follow });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', tagReadScope);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/hashtags/${tag}`, tagReadScope);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/hashtags/${tag}/follow`, {
    ...tagReadScope,
    method: follow ? 'PUT' : 'DELETE',
  });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/users/me', tagReadScope);
  expect(api).toHaveBeenCalledTimes(4);
});
it('stale owner and malformed/canonical mismatch never write', async () => {
  expect(await setHashtagFollow('DifferentTag', true, viewer)).toEqual(changed);
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await setHashtagFollow(tag, true, viewer)).toEqual(changed);
  expect(api).toHaveBeenCalledTimes(1);
});
it('denied public header does not invent proof of own blocked row', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Unavailable'));
  expect(await setHashtagFollow(tag, false, viewer)).toEqual(changed);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  null,
  {},
  { tag: 'wrongtag', following: true },
  { tag, following: false },
  { tag, following: 'true' },
])('wrong tag or desired receipt review-only %j', async (value) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(value);
  expect(await setHashtagFollow(tag, true, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  new ApiError(201, undefined, 'Wrong status'),
  new ApiError(404, undefined, 'Denied'),
  new Error('Lost'),
])('unconfirmed transport no replay %j', async (error) => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await setHashtagFollow(tag, true, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('current actor changed after native receipt cannot show old state', async () => {
  preflight();
  vi.mocked(api)
    .mockResolvedValueOnce({ tag, following: true })
    .mockResolvedValueOnce({ userId: other });
  expect(await setHashtagFollow(tag, true, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
