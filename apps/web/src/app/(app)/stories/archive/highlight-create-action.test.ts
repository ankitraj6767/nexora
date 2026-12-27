import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { createOwnHighlight } from './highlight-create-action';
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
const input = {
  owner,
  title: '  Fixture highlight  ',
  audience: 'FRIENDS' as const,
  storyIds: [first, second],
};
const story = (storyId: string) => ({
  id: storyId,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt: time,
  expiresAt: '2026-12-28T00:00:00Z',
});
const summary = {
  id,
  ownerId: owner,
  title: 'Fixture highlight',
  audience: 'FRIENDS',
  storyCount: 2,
  position: 0,
  createdAt: time,
  updatedAt: time,
  cover: { storyId: first, kind: 'TEXT' },
};
const detail = { highlight: summary, stories: [story(first), story(second)] };
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const writeScope = {
  method: 'POST',
  body: { title: 'Fixture highlight', audience: 'FRIENDS', storyIds: [first, second] },
  expectedStatus: 201,
  noRetry: true,
  rejectRedirect: true,
};
beforeEach(() => vi.resetAllMocks());
it('one exact native201 then independent exact current ordered membership and list; no replay/revalidation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce([summary]);
  expect(await createOwnHighlight(input)).toEqual({
    kind: 'confirmed',
    highlight: summary,
    items: [summary],
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/highlights', writeScope],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/highlights/' + id, readScope],
    ['/api/v1/users/me', readScope],
    ['/api/v1/stories/users/' + owner + '/highlights', readScope],
  ]);
});
it.each([
  { ...input, owner: 'invalid' },
  { ...input, title: '' },
  { ...input, title: 'bad\u0001title' },
  { ...input, storyIds: [] },
  { ...input, storyIds: [first, first] },
  { ...input, storyIds: ['invalid'] },
])('malformed immutable selection rejected before native write %#', async (value) => {
  const receipt = await createOwnHighlight(value);
  expect(['rejected', 'retired']).toContain(receipt.kind);
  expect(api).not.toHaveBeenCalled();
});
it('current account changed before submit no write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await createOwnHighlight(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', readScope);
});
it.each([
  { ...summary, ownerId: other },
  { ...summary, title: 'Different' },
  { ...summary, audience: 'PUBLIC' },
  { ...summary, storyCount: 1 },
  { ...summary, cover: { storyId: second, kind: 'TEXT' } },
  null,
])('malformed native201 summary cannot claim success or read unrelated item %#', async (value) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(value);
  expect(await createOwnHighlight(input)).toEqual({ kind: 'unconfirmed' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...detail, stories: [story(second), story(first)] },
  { ...detail, stories: [story(first), { ...story(second), authorId: other }] },
  { ...detail, stories: [story(first)] },
  { ...detail, highlight: { ...summary, title: 'Changed by other device' } },
])('summary count alone is not membership proof %#', async (value) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(value);
  expect(await createOwnHighlight(input)).toEqual({ kind: 'unconfirmed' });
  expect(api).toHaveBeenCalledTimes(4);
});
it('confirmed exact membership, independent list outage remains unavailable instead of fabricated whole list', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await createOwnHighlight(input)).toEqual({
    kind: 'confirmed',
    highlight: summary,
    items: null,
  });
});
it.each([400, 403, 422, 404, 408, 409, 503])(
  'definite ordinary rejection vs ambiguity after one native write, never replay %i',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
    expect(await createOwnHighlight(input)).toEqual({
      kind: [400, 403, 422].includes(status) ? 'rejected' : 'unconfirmed',
    });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
