import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { suggestSearchBox } from './search-suggest-actions';
import { ownSearchScope } from './search-recent';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const user = {
  type: 'USER',
  id: '33333333-3333-4333-8333-333333333333',
  handle: 'fixture.user',
  title: 'Current fixture',
  verified: false,
};
const tag = {
  type: 'HASHTAG',
  id: '44444444-4444-4444-8444-444444444444',
  title: 'fixture',
  popularity: 3,
};
const native = (results: unknown[], degraded = false) => ({ results, hasMore: false, degraded });
beforeEach(() => vi.resetAllMocks());

it('one current owner proof, exact existing bounded history-free user and tag endpoints, immutable query receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(native([user]))
    .mockResolvedValueOnce(native([tag]));
  expect(await suggestSearchBox('fixture', owner)).toEqual({
    kind: 'ready',
    owner,
    query: 'fixture',
    partial: false,
    suggestions: [
      { kind: 'user', id: user.id, handle: user.handle, name: user.title, verified: false },
      { kind: 'tag', id: tag.id, tag: 'fixture', posts: 3 },
    ],
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', ownSearchScope);
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/search/users/suggest?q=fixture&limit=5',
    ownSearchScope,
  );
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/search/hashtags?q=fixture&limit=4',
    ownSearchScope,
  );
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  ['@fixture', 'USER'],
  ['#fixture', 'HASHTAG'],
] as const)('sigil scopes exact native %s %s', async (query, kind) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(native([kind === 'USER' ? user : tag]));
  const result = await suggestSearchBox(query, owner);
  expect(result).toMatchObject({ kind: 'ready', owner, query, partial: false });
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(
    2,
    kind === 'USER'
      ? '/api/v1/search/users/suggest?q=fixture&limit=5'
      : '/api/v1/search/hashtags?q=fixture&limit=4',
    ownSearchScope,
  );
});
it('changed current actor is retired before querying; unavailable viewer does not anonymously suggest', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await suggestSearchBox('@fixture', owner)).toEqual({ kind: 'scope-changed' });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await suggestSearchBox('@fixture', owner)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledOnce();
});
it.each([
  native([{ ...user, handle: 'fixture/other' }]),
  native([{ ...user, handle: 'fixture..user' }]),
  native([{ ...user, id: 'invalid' }]),
  native([{ ...user, verified: 'true' }]),
  native([user, user]),
  native([{ ...user, type: 'POST' }]),
  { results: [user], hasMore: false },
  null,
])('malformed user result is unavailable, never linkable %#', async (response) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(response);
  expect(await suggestSearchBox('@fixture', owner)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  native([{ ...tag, title: 'bad/route' }]),
  native([{ ...tag, popularity: -1 }]),
  native([{ ...tag, popularity: 1.5 }]),
  native([tag, tag]),
  native([{ ...tag, id: 'bad' }]),
])('malformed tag result does not expose guessed path or count %#', async (response) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(response);
  expect(await suggestSearchBox('#fixture', owner)).toEqual({ kind: 'unavailable' });
});
it('partial/degraded authorized exact bucket is not an all-available claim', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(native([user], true))
    .mockRejectedValueOnce(new Error('unavailable'));
  expect(await suggestSearchBox('fixture', owner)).toMatchObject({
    kind: 'ready',
    owner,
    query: 'fixture',
    partial: true,
    suggestions: [{ kind: 'user', id: user.id }],
  });
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(native([], true));
  expect(await suggestSearchBox('@fixture', owner)).toEqual({
    kind: 'ready',
    owner,
    query: '@fixture',
    suggestions: [],
    partial: true,
  });
});
