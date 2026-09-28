'use server';

import { ApiError } from '@/lib/api';
import { getT } from '@/i18n/server';
import { fetchGraphPage, type GraphCursor, type GraphListKind, type GraphPage } from './graph-list';

/**
 * "Load more" on a followers, following or friends list.
 *
 * A Server Action rather than a URL cursor, so earlier rows stay on screen and focus can move to the first new
 * one. The call goes out with the reader's own session, so the list's privacy gate is the server's exactly as it
 * is on the first page: this action adds no access, it only relays the cursor.
 *
 * Inputs are checked before anything is sent — a Server Action is a public endpoint, and a malformed cursor
 * should be refused here rather than forwarded.
 */

export type GraphPageResult = { ok: true; page: GraphPage } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LISTS: readonly GraphListKind[] = ['followers', 'following', 'friends'];

export async function loadGraphPage(
  list: GraphListKind,
  userId: string,
  cursor: GraphCursor,
): Promise<GraphPageResult> {
  const t = await getT();
  if (
    !LISTS.includes(list) ||
    !UUID.test(userId) ||
    !UUID.test(cursor?.beforeId ?? '') ||
    Number.isNaN(Date.parse(cursor?.before ?? ''))
  ) {
    return { ok: false, error: t('graphList.loadMoreFailed') };
  }
  try {
    return {
      ok: true,
      page: await fetchGraphPage(list, userId, {
        before: cursor.before,
        beforeId: cursor.beforeId,
      }),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ApiError ? error.message : t('graphList.loadMoreFailed'),
    };
  }
}
