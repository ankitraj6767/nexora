import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readSortedComments } from './comment-sort-actions';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const postId = '0191bedb-95c0-7000-8000-000000000001';
const first = { id: 'a', postId, replies: [] };
const second = { id: 'b', postId, replies: [] };
beforeEach(() => vi.resetAllMocks());

it('returns authoritative server order with no revalidation or write', async () => {
  vi.mocked(api).mockResolvedValueOnce([second, first]);
  expect(await readSortedComments(postId, 'NEWEST', 50)).toEqual({
    ok: true,
    sort: 'NEWEST',
    thread: [second, first],
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/posts/${postId}/comments?limit=50&sort=NEWEST`,
    { expectedStatus: 200, onHeaders: expect.any(Function) as unknown },
  );
});

it('refuses malformed inputs without any network call', async () => {
  expect(await readSortedComments(postId, 'UNKNOWN' as 'NEWEST', 50)).toEqual({ ok: false });
  expect(await readSortedComments('bad/post', 'NEWEST', 50)).toEqual({ ok: false });
  expect(await readSortedComments(postId, 'NEWEST', 51)).toEqual({ ok: false });
  expect(api).not.toHaveBeenCalled();
});

it('does not return a cross-post row or malformed thread', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([{ ...first, postId: 'other' }])
    .mockResolvedValueOnce({ items: [] });
  expect(await readSortedComments(postId, 'NEWEST', 50)).toEqual({ ok: false });
  expect(await readSortedComments(postId, 'NEWEST', 50)).toEqual({ ok: false });
});

it.each([401, 403, 404, 503])(
  'distinguishes actual authorization denial %s from a read outage',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Refused'));
    expect(await readSortedComments(postId, 'NEWEST', 50)).toEqual({
      ok: false,
      denied: status !== 503,
    });
  },
);

it('keeps native short or empty continuation and exact origin; malformed/repeated headers fail', async () => {
  vi.mocked(api).mockImplementationOnce((_path, options) => {
    options?.onHeaders?.(new Headers({ 'X-Next-Cursor': 'opaque_next' }));
    return Promise.resolve([]);
  });
  expect(await readSortedComments(postId, 'NEWEST', 50, 'opaque_first')).toEqual({
    ok: true,
    sort: 'NEWEST',
    thread: [],
    nextCursor: 'opaque_next',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/posts/${postId}/comments?limit=50&sort=NEWEST&cursor=opaque_first`,
    { expectedStatus: 200, onHeaders: expect.any(Function) as unknown },
  );
  vi.mocked(api).mockImplementationOnce((_path, options) => {
    options?.onHeaders?.(new Headers({ 'X-Next-Cursor': 'opaque_first' }));
    return Promise.resolve([]);
  });
  expect(await readSortedComments(postId, 'NEWEST', 50, 'opaque_first')).toEqual({
    ok: false,
    denied: false,
  });
});
