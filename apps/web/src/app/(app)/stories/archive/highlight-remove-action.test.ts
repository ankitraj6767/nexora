import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { removeOwnHighlightStory } from './highlight-remove-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const remaining = '44444444-4444-4444-8444-444444444444';
const highlightId = '55555555-5555-4555-8555-555555555555';
const time = '2026-12-27T00:00:00Z';
const input = { owner, highlightId, storyId: first };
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
const path = '/api/v1/stories/highlights/' + highlightId;
const writeScope = { method: 'DELETE', expectedStatus: 204, noRetry: true, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());
it('exact selected current detail then native204, independent current detail and authoritative list/count/cover, no guessed decrement', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first, remaining]))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([remaining]))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce([summary([remaining])]);
  expect(await removeOwnHighlightStory(input)).toEqual({
    kind: 'confirmed',
    detail: detail([remaining]),
    items: [summary([remaining])],
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', readScope],
    [path, readScope],
    [path + '/stories/' + first, writeScope],
    ['/api/v1/users/me', readScope],
    [path, readScope],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/users/' + owner + '/highlights', readScope],
  ]);
});
it('already missing in actual selected current detail, no write or claim removed', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([remaining]));
  expect(await removeOwnHighlightStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...input, storyId: 'invalid' },
  { ...input, highlightId: 'invalid' },
  { ...input, owner: 'invalid' },
])('invalid selected scope never writes %#', async (value) => {
  expect(['rejected', 'retired']).toContain((await removeOwnHighlightStory(value)).kind);
  expect(api).not.toHaveBeenCalled();
});
it('changed owner before selected current detail retires without write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await removeOwnHighlightStory(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
});
it('even exact native204 with selected still present or wrong own detail remains uncertain, no replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first, remaining]))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first, remaining]));
  expect(await removeOwnHighlightStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([
  new Error('lost receipt'),
  new ApiError(404, undefined, 'fixture'),
  new ApiError(503, undefined, 'fixture'),
])('unknown/inconsistent native delete never replays %s', async (error) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first, remaining]))
    .mockRejectedValueOnce(error);
  expect(await removeOwnHighlightStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('unexpected body is not an exact native204 receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first]))
    .mockResolvedValueOnce({});
  expect(await removeOwnHighlightStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('confirmed current empty detail is real, independent list unavailable not fake no highlights', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([first]))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail([]))
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new Error('list unavailable'));
  expect(await removeOwnHighlightStory(input)).toEqual({
    kind: 'confirmed',
    detail: detail([]),
    items: null,
  });
});
