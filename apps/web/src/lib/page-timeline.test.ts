import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  loadPageTimeline,
  pageTimelinePosition,
  pageTimelineHref,
  InvalidPageTimelineCursor,
} from './page-timeline';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const id = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  first = '33333333-3333-4333-8333-333333333333',
  second = '44444444-4444-4444-8444-444444444444';
const page = { id, state: 'PUBLISHED' } as const;
const time = '2026-12-26T10:20:30.123456Z',
  before = '2026-12-27T00:00:00Z',
  cursor = 'opaque_key-1';
const row = {
  id: first,
  authorPage: { pageId: id, slug: 'fixture', name: 'Fixture page', verified: false },
  audience: 'PUBLIC',
  createdAt: time,
};
const last = { ...row, id: second };
const read = { anonymous: false, expectedStatus: 200, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());
it('latest signed read uses exact page path, preserves server UUID tie order and opaque continuation', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    items: [last, row],
    nextCursor: cursor,
    totalCount: null,
  });
  expect(await loadPageTimeline(page, false, undefined, undefined, 2)).toEqual({
    items: [last, row],
    next: { kind: 'cursor', value: cursor },
    older: false,
    legacy: false,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/posts/page/${id}/page?limit=2`, read);
  expect(pageTimelineHref(id, { kind: 'cursor', value: cursor })).toBe(
    `/pages/${id}?cursor=${cursor}`,
  );
});
it('anonymous signed continuation retains full current exact native cursor and explicit null last page', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items: [row], nextCursor: null, totalCount: null });
  expect(await loadPageTimeline(page, true, undefined, cursor, 20)).toEqual({
    items: [row],
    next: null,
    older: true,
    legacy: false,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/posts/page/${id}/page?limit=20&cursor=${cursor}`,
    { ...read, anonymous: true },
  );
});
it.each([{ items: [] }, { items: [row] }])(
  'empty or short server page %j with signed continuation never inferred to end',
  async ({ items }) => {
    vi.mocked(api).mockResolvedValueOnce({ items, nextCursor: cursor, totalCount: null });
    expect(await loadPageTimeline(page, false, undefined, undefined, 20)).toEqual({
      items,
      next: { kind: 'cursor', value: cursor },
      older: false,
      legacy: false,
    });
  },
);
it('explicit legacy timestamp bookmarks only use legacy path, preserve full precision and label uncertainty', async () => {
  vi.mocked(api).mockResolvedValueOnce([row, last]);
  expect(await loadPageTimeline(page, false, before, undefined, 2)).toEqual({
    items: [row, last],
    next: { kind: 'legacy', value: time },
    older: true,
    legacy: true,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/posts/page/${id}?limit=2&before=2026-12-27T00%3A00%3A00Z`,
    read,
  );
  expect(pageTimelineHref(id, { kind: 'legacy', value: time })).toBe(
    `/pages/${id}?before=2026-12-26T10%3A20%3A30.123456Z`,
  );
});
it('short legacy arrays have no guessed timestamp but remain explicitly legacy', async () => {
  vi.mocked(api).mockResolvedValueOnce([row]);
  expect(await loadPageTimeline(page, false, before, undefined, 20)).toEqual({
    items: [row],
    next: null,
    older: true,
    legacy: true,
  });
});
it.each([
  { before, cursor },
  { cursor: '../bad' },
  { cursor: ['duplicate'] },
  { cursor: '' },
  { cursor: 'x'.repeat(513) },
  { before: '2026-02-30T12:00:00Z' },
  { before: ['duplicate'] },
])('malformed/conflicting position %j rejected before any read', async (value) => {
  await expect(loadPageTimeline(page, false, value.before, value.cursor)).rejects.toBeInstanceOf(
    InvalidPageTimelineCursor,
  );
  expect(api).not.toHaveBeenCalled();
});
it.each(['DRAFT', 'UNPUBLISHED'] as const)(
  'unpublished %s timeline never reads legacy or signed route',
  async (state) => {
    await expect(loadPageTimeline({ id, state }, false, undefined, undefined)).rejects.toThrow();
    expect(api).not.toHaveBeenCalled();
    await expect(loadPageTimeline({ id, state }, false, before, undefined)).rejects.toThrow();
    expect(api).not.toHaveBeenCalled();
  },
);
it.each([403, 404, 503])(
  'published normal first signed denied/unavailable %s fails without fallback',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Synthetic unavailable'));
    await expect(loadPageTimeline(page, false, undefined, undefined)).rejects.toBeInstanceOf(
      ApiError,
    );
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith(`/api/v1/posts/page/${id}/page?limit=20`, read);
  },
);
it('native invalid bound/expired cursor never downgrades to legacy or latest', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Invalid' } }, ''),
  );
  await expect(loadPageTimeline(page, false, undefined, cursor)).rejects.toBeInstanceOf(
    InvalidPageTimelineCursor,
  );
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/posts/page/${id}/page?limit=20&cursor=${cursor}`,
    read,
  );
});
it.each([
  { items: [row], nextCursor: null },
  { items: [row], nextCursor: 'bad cursor', totalCount: null },
  { items: [row], nextCursor: null, totalCount: 10 },
  { items: [row, row], nextCursor: null, totalCount: null },
  { items: [{ ...row, authorPage: { pageId: other } }], nextCursor: null, totalCount: null },
  { items: [{ ...row, authorPage: undefined }], nextCursor: null, totalCount: null },
  { items: [{ ...row, authorId: other }], nextCursor: null, totalCount: null },
  { items: [{ ...row, audience: 'FRIENDS' }], nextCursor: null, totalCount: null },
])(
  'malformed/wrong visible page projection %j fails closed instead of leaking or fabricating end',
  async (response) => {
    vi.mocked(api).mockResolvedValueOnce(response);
    await expect(loadPageTimeline(page, true, undefined, undefined)).rejects.toThrow(
      'Page timeline unavailable',
    );
    expect(api).toHaveBeenCalledTimes(1);
  },
);
it('server self-repeating cursor is unavailable, not endless repeated page', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items: [row], nextCursor: cursor, totalCount: null });
  await expect(loadPageTimeline(page, false, undefined, cursor)).rejects.toThrow(
    'Page timeline unavailable',
  );
  expect(api).toHaveBeenCalledTimes(1);
});
it('latest position does not invent a timestamp and URLs stay scoped to exact page', () => {
  expect(pageTimelinePosition(undefined, undefined)).toEqual({ kind: 'latest' });
  expect(pageTimelineHref(id)).toBe(`/pages/${id}`);
});
