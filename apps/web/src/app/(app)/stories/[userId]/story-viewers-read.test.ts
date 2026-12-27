import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readOwnStoryViewers } from './story-viewers-read';
import { appendStoryViewers, exactStoryViewers } from '@/lib/story-viewers-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  third = '44444444-4444-4444-8444-444444444444',
  id = '33333333-3333-4333-8333-333333333333';
const createdAt = '2026-12-27T00:00:00.123456Z';
const story = {
  id,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt,
  expiresAt: '2026-12-28T00:00:00Z',
};
const row = {
  userId: other,
  handle: 'fixture.viewer',
  displayName: 'Fixture viewer',
  completed: true,
  viewedAt: '2026-12-27T01:00:00.123456788Z',
};
const newer = { ...row, userId: third, viewedAt: '2026-12-27T01:00:00.123456789Z' };
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());
it('current own exact selected story and newest first page, opaque continuation; strips unrelated fields', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockResolvedValueOnce(
      envelope([newer, { ...row, avatarMediaId: third, internal: 'not projected' }], 'next_opaque'),
    );
  expect(await readOwnStoryViewers(owner, id, createdAt)).toEqual({
    kind: 'ready',
    owner,
    storyId: id,
    createdAt,
    value: { items: [newer, row], nextCursor: 'next_opaque' },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', scope],
    [`/api/v1/stories/${id}`, scope],
    [`/api/v1/stories/${id}/viewers?limit=50`, scope],
  ]);
});
it('short and empty pages with current continuation are not exhausted; no native count inferred', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockResolvedValueOnce(envelope([], 'page_3'));
  expect(await readOwnStoryViewers(owner, id, createdAt, 'page_2')).toEqual({
    kind: 'ready',
    owner,
    storyId: id,
    createdAt,
    value: { items: [], nextCursor: 'page_3' },
  });
  expect(api).toHaveBeenLastCalledWith(
    `/api/v1/stories/${id}/viewers?limit=50&cursor=page_2`,
    scope,
  );
});
it('old owner denied before any selected story or private viewers read', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await readOwnStoryViewers(owner, id, createdAt)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
});
it.each([
  { ...story, authorId: other },
  { ...story, id: third },
  { ...story, createdAt: '2026-12-27T02:00:00Z' },
  null,
])('selected current own frame proof invalid %#', async (value) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(value);
  expect(await readOwnStoryViewers(owner, id, createdAt)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('bad cursor never reads, invalid native cursor gives explicit unavailable; no anonymous or legacy fallback', async () => {
  expect(await readOwnStoryViewers(owner, id, createdAt, 'bad?cursor')).toEqual({
    kind: 'unavailable',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockRejectedValueOnce(new ApiError(400, undefined, 'fixture'));
  expect(await readOwnStoryViewers(owner, id, createdAt, 'old_cursor')).toEqual({
    kind: 'unavailable',
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([401, 403, 404])('native private selected/read denial retires scope %s', async (status) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
  expect(await readOwnStoryViewers(owner, id, createdAt)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('current unavailable read never represents empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(story)
    .mockRejectedValueOnce(new Error('unavailable'));
  expect(await readOwnStoryViewers(owner, id, createdAt)).toEqual({ kind: 'unavailable' });
});
it.each([
  envelope([row, row]),
  envelope([row, newer]),
  envelope([{ ...row, userId: owner }]),
  envelope([{ ...row, handle: '../account' }]),
  envelope([{ ...row, viewedAt: 'not instant' }]),
  envelope([{ ...row, completed: 'true' }]),
  { items: [], nextCursor: null, totalCount: 4 },
  { items: [] },
  envelope([], 'same_cursor'),
])('malformed page not empty/confirmed %#', (value) =>
  expect(exactStoryViewers(value, owner, 'same_cursor')).toBeNull(),
);
it('nullable display values are neutral no fabricated identifier or link; equal-time exact UUID tie order', () => {
  const unresolved = { ...row, handle: null, displayName: null };
  expect(
    exactStoryViewers(envelope([{ ...newer, viewedAt: row.viewedAt }, unresolved]), owner)?.items,
  ).toEqual([
    { ...newer, viewedAt: row.viewedAt },
    { userId: other, viewedAt: row.viewedAt, completed: true },
  ]);
});
it('append preserves nanosecond/uuid order and rejects duplicate or reversed boundary', () => {
  expect(appendStoryViewers([newer], [row])).toEqual([newer, row]);
  expect(appendStoryViewers([newer], [newer])).toBeNull();
  expect(appendStoryViewers([row], [newer])).toBeNull();
  expect(appendStoryViewers([newer], [])).toEqual([newer]);
});
