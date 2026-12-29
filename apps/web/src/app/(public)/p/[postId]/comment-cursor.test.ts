import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { readInitialCommentPage } from './post-comment-read';
import { readCommentCursor } from './comment-cursor';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const postId = '0191bedb-95c0-7000-8000-000000000001';
beforeEach(() => vi.resetAllMocks());
it.each([true, false])(
  'native initial window keeps existing read mode and continuation, including empty window %s',
  async (anonymous) => {
    vi.mocked(api).mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers({ 'X-Next-Cursor': 'opaque_next' }));
      return Promise.resolve([]);
    });
    expect(await readInitialCommentPage(postId, 'OLDEST', 50, anonymous)).toEqual({
      comments: [],
      nextCursor: 'opaque_next',
    });
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/posts/${postId}/comments?limit=50&sort=OLDEST`,
      { anonymous, onHeaders: expect.any(Function) as unknown },
    );
  },
);
it('only absent native header means end; malformed, merged or repeated header is not terminal', () => {
  expect(readCommentCursor(new Headers())).toBeUndefined();
  for (const next of ['', 'opaque,another', 'opaque=', 'same'])
    expect(() => readCommentCursor(new Headers({ 'X-Next-Cursor': next }), 'same')).toThrow();
});
