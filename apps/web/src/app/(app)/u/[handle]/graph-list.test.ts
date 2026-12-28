import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import { fetchGraphPage, GRAPH_PAGE_SIZE, type GraphListKind } from './graph-list';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/people', () => ({ hydratePeople: vi.fn() }));
const account = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const since = '2026-12-28T00:00:00.123456Z';
const row = { userId, since, handle: 'fixture', displayName: 'Fixture', verified: false };
const next = { before: since, beforeId: userId };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(hydratePeople).mockResolvedValue(new Map());
});
const kinds: GraphListKind[] = ['followers', 'following', 'friends'];
it.each(kinds)(
  'known %s short page survives transient probe failure then actual empty retry is terminal',
  async (kind) => {
    vi.mocked(api)
      .mockResolvedValueOnce([row])
      .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'))
      .mockResolvedValueOnce([]);
    const result = await fetchGraphPage(kind, account, null);
    expect(result).toMatchObject({ rows: [{ userId, since }], next, probeUnavailable: true });
    const path = {
      followers: `/api/v1/graph/followers/${account}`,
      following: `/api/v1/graph/following/${account}`,
      friends: `/api/v1/graph/friends/${account}`,
    }[kind];
    expect(api).toHaveBeenNthCalledWith(1, `${path}?limit=${GRAPH_PAGE_SIZE}`);
    const params = new URLSearchParams({ limit: '1', before: since, beforeId: userId });
    expect(api).toHaveBeenNthCalledWith(2, `${path}?${params}`);
    expect(await fetchGraphPage(kind, account, result.next)).toEqual({ rows: [], next: null });
    params.set('limit', String(GRAPH_PAGE_SIZE));
    expect(api).toHaveBeenNthCalledWith(3, `${path}?${params}`);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it.each([403, 404, 400, 401])(
  'ordinary native refusal %i on existing probe still propagates',
  async (status) => {
    const error = new ApiError(status, undefined, 'Refused');
    vi.mocked(api).mockResolvedValueOnce([row]).mockRejectedValueOnce(error);
    await expect(fetchGraphPage('followers', account, null)).rejects.toBe(error);
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it.each([true, false])(
  'successful short probe %s preserves native continuation rule',
  async (hasMore) => {
    vi.mocked(api)
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce(hasMore ? [row] : []);
    expect(await fetchGraphPage('following', account, null)).toMatchObject({
      rows: [{ userId }],
      next: hasMore ? next : null,
    });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('empty/full native pages do not probe', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(Array.from({ length: GRAPH_PAGE_SIZE }, () => row));
  expect(await fetchGraphPage('followers', account, null)).toEqual({ rows: [], next: null });
  expect(await fetchGraphPage('followers', account, null)).toMatchObject({ next });
  expect(api).toHaveBeenCalledTimes(2);
});
