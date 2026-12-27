import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { addOwnHighlightSelection } from './highlight-add-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const second = '44444444-4444-4444-8444-444444444444';
const third = '66666666-6666-4666-8666-666666666666';
const highlightId = '55555555-5555-4555-8555-555555555555';
const time = '2026-12-27T00:00:00Z';
const input = { owner, highlightId, storyIds: [first, second, third] };
const story = (id: string) => ({
  id,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt: time,
  expiresAt: '2026-12-28T00:00:00Z',
});
const summary = (ids: string[]) => ({
  id: highlightId,
  ownerId: owner,
  title: 'Fixture',
  position: 0,
  audience: 'FRIENDS',
  storyCount: ids.length,
  createdAt: time,
  updatedAt: time,
  cover: ids[0] ? { storyId: ids[0], kind: 'TEXT' } : null,
});
const detail = (ids: string[]) => ({ highlight: summary(ids), stories: ids.map(story) });
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const writeScope = (storyId: string) => ({
  method: 'POST',
  body: { storyId },
  expectedStatus: 200,
  noRetry: true,
  rejectRedirect: true,
});
const writes = () => vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST');
beforeEach(() => vi.resetAllMocks());
it('already confirmed membership skipped, native200 for each missing selected ID followed by independent exact current detail and list', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first]))
    .mockResolvedValueOnce(summary([first, second]))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first, second]))
    .mockResolvedValueOnce(summary([first, second, third]))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first, second, third]))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce([summary([first, second, third])]);
  expect(await addOwnHighlightSelection(input)).toEqual({
    kind: 'confirmed',
    confirmedCount: 3,
    items: [summary([first, second, third])],
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/highlights/' + highlightId, readScope],
    ['/api/v1/stories/highlights/' + highlightId + '/stories', writeScope(second)],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/highlights/' + highlightId, readScope],
    ['/api/v1/stories/highlights/' + highlightId + '/stories', writeScope(third)],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/highlights/' + highlightId, readScope],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/users/' + owner + '/highlights', readScope],
  ]);
});
it('all already present means no native write; current list outage remains unavailable', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first, second, third]))
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await addOwnHighlightSelection(input)).toEqual({
    kind: 'confirmed',
    confirmedCount: 3,
    items: null,
  });
  expect(writes()).toEqual([]);
});
it('owner mismatch before selected detail stops before any write, malformed IDs rejected', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await addOwnHighlightSelection(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  expect(await addOwnHighlightSelection({ ...input, storyIds: [first, first] })).toEqual({
    kind: 'rejected',
  });
  expect(api).not.toHaveBeenCalled();
});
it('known latest selected count retained on actual next request ambiguous; never write following story', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([]))
    .mockResolvedValueOnce(summary([first]))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first]))
    .mockRejectedValueOnce(new Error('lost response'));
  expect(await addOwnHighlightSelection(input)).toEqual({ kind: 'review', confirmedCount: 1 });
  expect(writes()).toEqual([
    ['/api/v1/stories/highlights/' + highlightId + '/stories', writeScope(first)],
    ['/api/v1/stories/highlights/' + highlightId + '/stories', writeScope(second)],
  ]);
});
it('a summary count matching intended add cannot confirm exact association or advance next mutation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([]))
    .mockResolvedValueOnce(summary([first]))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([second]));
  expect(await addOwnHighlightSelection(input)).toEqual({ kind: 'review', confirmedCount: 1 });
  expect(writes()).toHaveLength(1);
});
it('concurrent removal of previously confirmed selected membership stops, never re-adds that story or advances', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first]))
    .mockResolvedValueOnce(summary([second]))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([second]));
  expect(await addOwnHighlightSelection(input)).toEqual({ kind: 'review', confirmedCount: 1 });
  expect(writes()).toEqual([
    ['/api/v1/stories/highlights/' + highlightId + '/stories', writeScope(second)],
  ]);
});
it.each([null, { ...summary([first]), ownerId: other }, { ...summary([first]), id: other }])(
  'malformed/foreign native summary after attempt stops without unrelated read or replay %#',
  async (receipt) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(detail([]))
      .mockResolvedValueOnce(receipt);
    expect(await addOwnHighlightSelection(input)).toEqual({ kind: 'review', confirmedCount: 0 });
    expect(api).toHaveBeenCalledTimes(3);
    expect(writes()).toHaveLength(1);
  },
);
it('current detail unavailable before any write gives no invented confirmed count', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await addOwnHighlightSelection(input)).toEqual({ kind: 'review', confirmedCount: null });
  expect(writes()).toEqual([]);
});
