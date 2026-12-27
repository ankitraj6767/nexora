import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { clearSearchHistory } from './search-actions';
import { exactRecentSearches, loadOwnRecentSearches, ownSearchScope } from './search-recent';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '0191bedb-95c0-7000-8000-000000000001';
const other = '0191bedb-95c0-7000-8000-000000000002';
const row = { query: 'synthetic private search', searchedAt: '2026-12-27T00:00:00.123456789Z' };
beforeEach(() => vi.resetAllMocks());

it.each([{ items: [] }, { items: [row] }])(
  'reads current exact own native recent list, including genuine empty %#',
  async ({ items }) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(items);
    expect(await loadOwnRecentSearches()).toEqual({ kind: 'ready', owner, items });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', ownSearchScope);
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/search/recent', ownSearchScope);
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it.each([null, undefined, {}, { userId: 'bad' }])(
  'unavailable/malformed viewer cannot read any history %#',
  async (me) => {
    vi.mocked(api).mockResolvedValueOnce(me);
    expect(await loadOwnRecentSearches()).toEqual({ kind: 'unavailable' });
    expect(api).toHaveBeenCalledOnce();
  },
);
it.each(
  [
    null,
    undefined,
    {},
    [null],
    [row, row],
    [{ ...row, query: '' }],
    [{ ...row, query: 'a' }],
    [{ ...row, query: '😀'.repeat(201) }],
    [{ ...row, searchedAt: 'invalid' }],
    Array.from({ length: 21 }, () => row),
  ].map((value) => ({ value })),
)('malformed native list is unavailable, never empty or partial %#', async ({ value }) => {
  expect(exactRecentSearches(value)).toBeNull();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(value);
  expect(await loadOwnRecentSearches()).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('native history denial and transport loss do not masquerade as empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(403, undefined, 'private fixture'));
  expect(await loadOwnRecentSearches()).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('confirms exact own DELETE204 and never revalidates or replays', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(undefined);
  expect(await clearSearchHistory(owner)).toEqual({ kind: 'confirmed' });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', ownSearchScope);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/search/recent', {
    method: 'DELETE',
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('stale or malformed rendered actor never clears a different current account', async () => {
  expect(await clearSearchHistory('invalid')).toEqual({ kind: 'scope-changed' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await clearSearchHistory(owner)).toEqual({ kind: 'scope-changed' });
  expect(api).toHaveBeenCalledOnce();
});
it.each([401, 403, 404, 503, 202])(
  'native refusal/wrong status %s is unconfirmed, no replay',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(new ApiError(status, undefined, 'private fixture'));
    expect(await clearSearchHistory(owner)).toEqual({ kind: 'unconfirmed' });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('lost native receipt is unconfirmed, no additional DELETE', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockRejectedValueOnce(new Error('lost'));
  expect(await clearSearchHistory(owner)).toEqual({ kind: 'unconfirmed' });
  expect(api).toHaveBeenCalledTimes(2);
});
