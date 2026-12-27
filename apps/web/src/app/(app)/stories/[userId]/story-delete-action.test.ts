import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { deleteOwnStory } from './story-delete-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  remaining = '44444444-4444-4444-8444-444444444444';
const createdAt = '2026-12-27T00:00:00.123456Z';
const story = {
  id,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt,
  expiresAt: '2026-12-28T00:00:00Z',
};
const neighbor = { ...story, id: remaining };
const input = { owner, storyId: id, createdAt, kind: 'TEXT' as const };
const missing = new ApiError(
  404,
  { error: { code: 'STORY_NOT_FOUND', message: 'Fixture story unavailable' } },
  'fixture',
);
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const path = '/api/v1/stories/' + id;
beforeEach(() => vi.resetAllMocks());
it('exact current selected own story, native204, exact selected404 and fresh own archive/live read, no history inference or replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ items: [neighbor], nextCursor: 'older_opaque', totalCount: null })
    .mockResolvedValueOnce([neighbor]);
  expect(await deleteOwnStory(input)).toEqual({ kind: 'confirmed' });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', readScope],
    [path, readScope],
    [path, { method: 'DELETE', expectedStatus: 204, noRetry: true, rejectRedirect: true }],
    [path, readScope],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/archive?limit=30', readScope],
    ['/api/v1/stories/users/' + owner, readScope],
  ]);
});
it.each([
  { ...story, authorId: other },
  { ...story, id: remaining },
  { ...story, createdAt: '2026-12-27T01:00:00Z' },
  { ...story, kind: 'PHOTO' },
  null,
])('wrong current own selected frame no native delete %#', async (before) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(before);
  expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('changed owner or invalid selected frame retires/refuses before native story read', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await deleteOwnStory(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  expect(await deleteOwnStory({ ...input, storyId: 'bad' })).toEqual({ kind: 'rejected' });
  expect(api).not.toHaveBeenCalled();
});
it('already absent story on selected preflight is uncertainty not a delete receipt', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockRejectedValueOnce(missing);
  expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  new Error('lost'),
  new ApiError(404, undefined, 'fixture'),
  new ApiError(503, undefined, 'fixture'),
])('native deletion unknown never replays %s', async (error) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockRejectedValueOnce(error);
  expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('native204 but selected still available or generic404 is not confirmation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(story);
  expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new ApiError(404, undefined, 'fixture'));
  expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(4);
});
it('unexpected native body not confirmed; own archive outage/selected remains never false success', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockResolvedValueOnce({});
  expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ items: [story], nextCursor: null, totalCount: null });
  expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(6);
});
it.each([[story], [{ ...neighbor, authorId: other }], [neighbor, neighbor], null])(
  'native current live read inconsistent after deletion remains review %#',
  async (live) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(story)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce({ items: [], nextCursor: null, totalCount: null })
      .mockResolvedValueOnce(live);
    expect(await deleteOwnStory(input)).toEqual({ kind: 'review' });
    expect(api).toHaveBeenCalledTimes(7);
  },
);
