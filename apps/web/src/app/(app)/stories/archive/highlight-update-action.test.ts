import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { updateOwnHighlightField, type HighlightUpdateField } from './highlight-update-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const second = '44444444-4444-4444-8444-444444444444';
const id = '55555555-5555-4555-8555-555555555555';
const time = '2026-12-27T00:00:00Z';
const story = (storyId: string) => ({
  id: storyId,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt: time,
  expiresAt: '2026-12-28T00:00:00Z',
});
const original = {
  id,
  ownerId: owner,
  title: 'Current title',
  position: 0,
  audience: 'FRIENDS',
  storyCount: 2,
  createdAt: time,
  updatedAt: time,
  cover: { storyId: first, kind: 'TEXT' },
};
const detail = (highlight = original) => ({ highlight, stories: [story(first), story(second)] });
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const path = '/api/v1/stories/highlights/' + id;
const input = {
  owner,
  highlightId: id,
  field: 'title' as const,
  expected: 'Current title',
  value: '  New title  ',
};
const update = (field: HighlightUpdateField, expected: string | null, value: string) => ({
  owner,
  highlightId: id,
  field,
  expected,
  value,
});
beforeEach(() => vi.resetAllMocks());
it.each([
  ['title', 'Current title', 'New title', { title: 'New title' }],
  ['audience', 'FRIENDS', 'PUBLIC', { audience: 'PUBLIC' }],
  ['coverStoryId', first, second, { cover: { storyId: second, kind: 'TEXT' } }],
] as const)(
  'exact sparse %s native200 and current detail/list without overwriting unrelated fields',
  async (field, expected, value, change) => {
    // An unrelated field may validly differ from the original rendered state.
    const before =
      field === 'title'
        ? { ...original, audience: 'FOLLOWERS' }
        : { ...original, title: 'Other current title' };
    const after = { ...before, ...change };
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(detail(before))
      .mockResolvedValueOnce(after)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(detail(after))
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce([after]);
    expect(await updateOwnHighlightField(update(field, expected, value))).toEqual({
      kind: 'confirmed',
      detail: detail(after),
      items: [after],
    });
    expect(vi.mocked(api).mock.calls).toEqual([
      ['/api/v1/users/me', readScope],
      [path, readScope],
      [
        path,
        {
          method: 'PATCH',
          body: { [field]: value },
          expectedStatus: 200,
          noRetry: true,
          rejectRedirect: true,
        },
      ],
      ['/api/v1/users/me', readScope],
      [path, readScope],
      ['/api/v1/users/me', readScope],
      ['/api/v1/stories/users/' + owner + '/highlights', readScope],
    ]);
  },
);
it('known changed same field or selected cover absent is review-only before write, no CAS claim', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail({ ...original, title: 'Other device title' }));
  expect(await updateOwnHighlightField(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(detail());
  expect(await updateOwnHighlightField(update('coverStoryId', first, other))).toEqual({
    kind: 'review',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('changed actor retires before selected native read, no write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await updateOwnHighlightField(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
});
it.each([
  { ...input, value: '' },
  { ...input, value: 'bad\u0001title' },
  { ...input, value: 'Current title' },
  update('audience', 'FRIENDS', 'invalid'),
  update('coverStoryId', first, 'invalid'),
])('invalid/same desired field cannot write %#', async (value) => {
  expect(await updateOwnHighlightField(value)).toEqual({ kind: 'rejected' });
  expect(api).not.toHaveBeenCalled();
});
it.each([
  null,
  { ...original, title: 'Wrong' },
  { ...original, ownerId: other, title: 'New title' },
  { ...original, id: other, title: 'New title' },
])('wrong/malformed native200 summary cannot claim selected field saved %#', async (receipt) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail())
    .mockResolvedValueOnce(receipt);
  expect(await updateOwnHighlightField(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('exact summary but independent current selected field changed again is review, no overwrite/replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail())
    .mockResolvedValueOnce({ ...original, title: 'New title' })
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail({ ...original, title: 'Changed again' }));
  expect(await updateOwnHighlightField(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(5);
});
it('confirmed field independent current list unavailable, no fabricated list', async () => {
  const after = { ...original, title: 'New title' };
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail())
    .mockResolvedValueOnce(after)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail(after))
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await updateOwnHighlightField(input)).toEqual({
    kind: 'confirmed',
    detail: detail(after),
    items: null,
  });
});
it.each([400, 403, 422, 404, 408, 409, 503])(
  'ordinary rejection vs ambiguity after one write, never replay %i',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(detail())
      .mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
    expect(await updateOwnHighlightField(input)).toEqual({
      kind: [400, 403, 422].includes(status) ? 'rejected' : 'review',
    });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
