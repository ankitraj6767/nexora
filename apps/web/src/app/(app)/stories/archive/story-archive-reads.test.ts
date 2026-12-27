import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readOwnStoryArchive, readOwnHighlight, readOwnHighlights } from './story-archive-reads';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const item = {
  id,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt: '2026-12-27T00:00:00Z',
  expiresAt: '2026-12-28T00:00:00Z',
};
beforeEach(() => vi.resetAllMocks());
it('exact current owner proof before signed archive native result with no retries and explicit continuation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ items: [item], nextCursor: 'next_fixture', totalCount: null });
  expect(await readOwnStoryArchive(owner, 'current_fixture')).toEqual({
    kind: 'ready',
    owner,
    value: { items: [item], nextCursor: 'next_fixture' },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', scope],
    ['/api/v1/stories/archive?limit=30&cursor=current_fixture', scope],
  ]);
});
it.each([readOwnStoryArchive, readOwnHighlights, (id: string) => readOwnHighlight(id, other)])(
  'wrong owner proof or unavailable viewer retires before dependent read %#',
  async (read) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: other });
    expect(await read(owner)).toEqual({ kind: 'retired' });
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', scope);
    vi.resetAllMocks();
    vi.mocked(api).mockRejectedValueOnce(new Error('unavailable'));
    expect(await read(owner)).toEqual({ kind: 'retired' });
    expect(api).toHaveBeenCalledOnce();
  },
);
it.each([401, 403, 404, 503, 400])(
  'native denial retires; dependency/invalid cursor unavailable not fake empty %i',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
    expect(await readOwnStoryArchive(owner, 'current')).toEqual({
      kind: [401, 403, 404].includes(status) ? 'retired' : 'unavailable',
    });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('own empty highlight retry is valid and selected highlight mismatch cannot render a foreign detail', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce([]);
  expect(await readOwnHighlights(owner)).toEqual({ kind: 'ready', owner, value: [] });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/stories/users/' + owner + '/highlights', scope);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ highlight: { id, ownerId: other }, stories: [] });
  expect(await readOwnHighlight(owner, id)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/stories/highlights/' + id, scope);
});
