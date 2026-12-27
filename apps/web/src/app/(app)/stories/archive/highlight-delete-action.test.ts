import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { deleteOwnHighlight } from './highlight-delete-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const storyId = '33333333-3333-4333-8333-333333333333';
const id = '44444444-4444-4444-8444-444444444444';
const neighbor = '55555555-5555-4555-8555-555555555555';
const time = '2026-12-27T00:00:00.123456Z';
const story = {
  id: storyId,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt: time,
  expiresAt: '2026-12-28T00:00:00Z',
};
const summary = {
  id,
  ownerId: owner,
  title: 'Selected highlight',
  audience: 'FRIENDS',
  position: 0,
  storyCount: 1,
  createdAt: time,
  updatedAt: time,
  cover: { storyId, kind: 'TEXT' },
};
const otherRow = { ...summary, id: neighbor, title: 'Neighbor', position: 0 };
const detail = { highlight: summary, stories: [story] };
const expected = {
  title: summary.title,
  audience: summary.audience,
  storyCount: 1,
  coverStoryId: storyId,
  updatedAt: time,
};
const input = { owner, highlightId: id, expected };
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const path = '/api/v1/stories/highlights/' + id;
beforeEach(() => vi.resetAllMocks());
it('exact current selected immutable detail before native204 then complete own list absence, neighbors not fabricated', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce([otherRow]);
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'confirmed', items: [otherRow] });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', readScope],
    [path, readScope],
    [path, { method: 'DELETE', expectedStatus: 204, noRetry: true, rejectRedirect: true }],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/users/' + owner + '/highlights', readScope],
  ]);
});
it.each([
  { ...expected, title: 'Other title' },
  { ...expected, audience: 'PUBLIC' },
  { ...expected, storyCount: 2 },
  { ...expected, coverStoryId: neighbor },
  { ...expected, updatedAt: '2026-12-27T00:01:00Z' },
])(
  'known changed selected current detail refuses stale destructive intent before any write %#',
  async (stale) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(detail);
    expect(await deleteOwnHighlight({ ...input, expected: stale })).toEqual({ kind: 'review' });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('wrong owner proof stops immediately; malformed selected ID no write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  expect(await deleteOwnHighlight({ ...input, highlightId: 'bad' })).toEqual({ kind: 'rejected' });
  expect(api).not.toHaveBeenCalled();
});
it('native204 with current selected still present or malformed list is uncertain, no replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce([summary]);
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce([{ ...otherRow, ownerId: other }]);
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'review' });
});
it('exact current owner empty list confirms selected absence, not guessed empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce([]);
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'confirmed', items: [] });
});
it.each([
  new Error('lost receipt'),
  new ApiError(404, undefined, 'fixture'),
  new ApiError(503, undefined, 'fixture'),
])('uncertain native delete never invokes second mutation %s', async (error) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockRejectedValueOnce(error);
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('unexpected native body or current list outage cannot confirm delete from a summary', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({});
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new Error('unavailable'));
  expect(await deleteOwnHighlight(input)).toEqual({ kind: 'review' });
});
