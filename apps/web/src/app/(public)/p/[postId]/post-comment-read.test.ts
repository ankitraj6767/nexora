import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { postCommentSelection, readHeldComments } from './post-comment-read';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const postId = '0191bedb-95c0-7000-8000-000000000001';
const heldPath = `/api/v1/posts/${postId}/comments/held`;

beforeEach(() => {
  vi.mocked(api).mockReset();
});

it.each(['NEWEST', 'MOST_LIKED', 'RELEVANT'])('retries the same active %s order', (sort) => {
  expect(postCommentSelection(postId, sort)).toEqual({
    sort,
    retryHref: `/p/${postId}?sort=${sort}`,
  });
});

it.each([undefined, 'OLDEST', 'unknown', ['NEWEST', 'OLDEST']].map((sort) => ({ sort })))(
  'canonicalizes default or unrecognized order $sort',
  ({ sort }) => {
    expect(postCommentSelection(postId, sort)).toEqual({
      sort: 'OLDEST',
      retryHref: `/p/${postId}`,
    });
  },
);

it('never reads the private queue without both ownership and sign-in', async () => {
  await expect(readHeldComments(postId, false, true)).resolves.toEqual([]);
  await expect(readHeldComments(postId, true, false)).resolves.toEqual([]);
  await expect(readHeldComments(postId, false, false)).resolves.toEqual([]);
  expect(api).not.toHaveBeenCalled();
});

it.each([{ rows: [] }, { rows: [{ id: 'fixture-held' }] }])(
  'preserves the exact owner read result $rows',
  async ({ rows }) => {
    vi.mocked(api).mockResolvedValueOnce(rows);
    await expect(readHeldComments(postId, true, true)).resolves.toBe(rows);
    expect(api).toHaveBeenCalledExactlyOnceWith(heldPath);
  },
);

it.each([401, 403, 404])('keeps refusal or absence %s silent with no second read', async (status) => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Synthetic refusal.'));
  await expect(readHeldComments(postId, true, true)).resolves.toEqual([]);
  expect(api).toHaveBeenCalledExactlyOnceWith(heldPath);
});

it.each([new ApiError(503, undefined, 'Synthetic outage.'), new Error('Synthetic timeout.')])(
  'reports an owner read failure without returning a row or retrying',
  async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    await expect(readHeldComments(postId, true, true)).resolves.toBeNull();
    expect(api).toHaveBeenCalledExactlyOnceWith(heldPath);
  },
);
