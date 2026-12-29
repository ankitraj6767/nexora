'use server';

import { api, ApiError } from '@/lib/api';
import type { CommentView } from '@/lib/types';
import {
  confirmedCommentCreate,
  validCommentScope,
  type CommentCreateScope,
} from '@/lib/comment-receipt';
import { COMMENT_SORTS } from './post-comment-read';
import { commentCursor, commentPagePath, readCommentCursor } from './comment-cursor';

type Sort = (typeof COMMENT_SORTS)[number];
type SortRead =
  | { ok: true; sort: Sort; thread: CommentView[]; nextCursor?: string }
  | { ok: false; denied?: boolean };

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
  cursor?: string,
): Promise<SortRead> {
  if (
    typeof postId !== 'string' ||
    !UUID.test(postId) ||
    !COMMENT_SORTS.includes(sort) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (cursor !== undefined && !commentCursor(cursor))
  )
    return { ok: false };
  try {
    let nextCursor: string | undefined;
    const thread = await api<CommentView[]>(commentPagePath(postId, sort, limit, cursor), {
      expectedStatus: 200,
      onHeaders: (headers) => {
        nextCursor = readCommentCursor(headers, cursor);
      },
    });
    if (!Array.isArray(thread) || !samePost(thread, postId)) return { ok: false };
    return { ok: true, sort, thread, ...(nextCursor ? { nextCursor } : {}) };
  } catch (caught) {
    return {
      ok: false,
      denied: caught instanceof ApiError && [401, 403, 404].includes(caught.status),
    };
  }
}

export type ConfirmedGifReadScope = CommentCreateScope & { commentId: string; gifMediaId: string };

/** A committed GIF receipt is not a second comment history. Read the exact current visible
 * ordered window, then require the known own comment and attachment to be present in that window. */
export async function readConfirmedGifThread(
  scope: ConfirmedGifReadScope,
  sort: Sort,
  limit: number,
  cursor?: string,
): Promise<SortRead> {
  if (
    !scope ||
    typeof scope !== 'object' ||
    !validCommentScope(scope) ||
    typeof scope.commentId !== 'string' ||
    !UUID.test(scope.commentId) ||
    !UUID.test(scope.gifMediaId) ||
    !COMMENT_SORTS.includes(sort) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (cursor !== undefined && !commentCursor(cursor))
  )
    return { ok: false };
  const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', exact);
    if (me?.userId !== scope.viewerId) return { ok: false, denied: true };
    let nextCursor: string | undefined;
    const thread = await api<CommentView[]>(commentPagePath(scope.postId, sort, limit, cursor), {
      ...exact,
      onHeaders: (headers) => {
        nextCursor = readCommentCursor(headers, cursor);
      },
    });
    if (!Array.isArray(thread)) return { ok: false };
    const seen = new Set<string>();
    let found: CommentView | undefined;
    function currentRows(rows: CommentView[]): boolean {
      return rows.every((row) => {
        if (
          !row ||
          typeof row.id !== 'string' ||
          !UUID.test(row.id) ||
          row.postId !== scope.postId ||
          seen.has(row.id)
        )
          return false;
        seen.add(row.id);
        if (row.id === scope.commentId) found = row;
        return (
          row.replies === undefined || (Array.isArray(row.replies) && currentRows(row.replies))
        );
      });
    }
    if (!currentRows(thread) || !confirmedCommentCreate(found, scope)) return { ok: false };
    return { ok: true, sort, thread, ...(nextCursor ? { nextCursor } : {}) };
  } catch (caught) {
    return {
      ok: false,
      denied: caught instanceof ApiError && [401, 403, 404].includes(caught.status),
    };
  }
}
