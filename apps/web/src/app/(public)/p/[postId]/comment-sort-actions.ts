'use server';

import { api, ApiError } from '@/lib/api';
import type { CommentView } from '@/lib/types';
import { COMMENT_SORTS } from './post-comment-read';

type Sort = (typeof COMMENT_SORTS)[number];
type SortRead = { ok: true; sort: Sort; thread: CommentView[] } | { ok: false; denied?: boolean };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function samePost(rows: CommentView[], postId: string): boolean {
  return rows.every(
    (row) =>
      row &&
      typeof row.id === 'string' &&
      row.postId === postId &&
      (row.replies === undefined || (Array.isArray(row.replies) && samePost(row.replies, postId))),
  );
}

/** Read the server's current order using the ordinary viewer-scoped endpoint. No mutation, route
 * invalidation, or client-side sort. The backend reapplies the post and muted-content gates. */
export async function readSortedComments(
  postId: string,
  sort: Sort,
  limit: number,
): Promise<SortRead> {
  if (
    typeof postId !== 'string' ||
    !UUID.test(postId) ||
    !COMMENT_SORTS.includes(sort) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    return { ok: false };
  try {
    const thread = await api<CommentView[]>(
      `/api/v1/posts/${postId}/comments?limit=${limit}&sort=${sort}`,
      { expectedStatus: 200 },
    );
    if (!Array.isArray(thread) || !samePost(thread, postId)) return { ok: false };
    return { ok: true, sort, thread };
  } catch (caught) {
    return {
      ok: false,
      denied: caught instanceof ApiError && [401, 403, 404].includes(caught.status),
    };
  }
}
