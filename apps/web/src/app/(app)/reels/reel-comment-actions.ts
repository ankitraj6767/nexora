'use server';

import { api, ApiError } from '@/lib/api';
import type { CommentView, PostView } from '@/lib/types';
import { getT } from '@/i18n/server';
import type { ActionResult } from '../actions';

/**
 * Reads for the in-player comments panel on a reel.
 *
 * A reel's comments are its companion post's comments (`ShortVideoView.postId`), so this reads exactly what the
 * post page reads — `GET /posts/{postId}/comments` with `sort` and `cursor` — and the writes reuse the post page's
 * comment actions. The post's own gate runs first on the server: a reel the viewer may not see answers 404 here
 * rather than an empty thread.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SORTS = new Set(['OLDEST', 'NEWEST', 'MOST_LIKED', 'RELEVANT']);
const PAGE_SIZE = 20;

export interface ReelCommentsPage {
  comments: CommentView[];
  /** From `X-Next-Cursor`; absent on the last page. */
  nextCursor?: string;
  /**
   * Whether the viewer may comment — `PostView.canReply`, the server's answer. Only read with the first page,
   * since a later page cannot change it.
   */
  canComment?: boolean;
}

/**
 * One page of a reel's comment thread.
 *
 * The body stays a bare array on the server, so the next page's cursor is read from the `X-Next-Cursor` header.
 * The first page also reads the companion post for `canReply`, so the composer is offered only where the server
 * would accept a comment.
 */
export async function reelComments(
  postId: string,
  sort: string,
  cursor?: string | null,
): Promise<ActionResult & { page?: ReelCommentsPage }> {
  const t = await getT();
  if (!UUID.test(postId) || !SORTS.has(sort)) {
    return { ok: false, error: t('reels.commentsLoadError') };
  }
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), sort });
  if (cursor) {
    params.set('cursor', cursor);
  }
  let nextCursor: string | undefined;
  try {
    const [comments, post] = await Promise.all([
      api<CommentView[]>(`/api/v1/posts/${postId}/comments?${params.toString()}`, {
        onHeaders: (headers) => {
          nextCursor = headers.get('X-Next-Cursor') ?? undefined;
        },
      }),
      cursor ? Promise.resolve(null) : api<PostView>(`/api/v1/posts/${postId}`),
    ]);
    return {
      ok: true,
      page: {
        comments,
        nextCursor,
        ...(post ? { canComment: post.canReply } : {}),
      },
    };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: t('reels.commentsLoadError') };
  }
}
