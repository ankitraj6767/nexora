'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { getT } from '@/i18n/server';
import type { ActionResult } from '../actions';
import {
  fetchOwnListPage,
  type OwnListCursor,
  type OwnListKind,
  type OwnListPage,
} from './own-lists';

/**
 * "Load more" on the caller's own muted, restricted and close-friends lists, and adding a close friend from the
 * settings screen.
 *
 * Inputs are checked before anything is sent: a Server Action is a public endpoint, and a malformed cursor or id
 * should be refused here rather than forwarded. The calls go out with the reader's own session, and the endpoints
 * only ever answer for that account, so this adds no access.
 */

export type OwnListPageResult = { ok: true; page: OwnListPage } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: readonly OwnListKind[] = ['muted', 'restricted', 'closeFriends'];

export async function loadOwnListPage(
  kind: OwnListKind,
  cursor: OwnListCursor,
): Promise<OwnListPageResult> {
  const t = await getT();
  if (
    !KINDS.includes(kind) ||
    !UUID.test(cursor?.beforeId ?? '') ||
    Number.isNaN(Date.parse(cursor?.before ?? ''))
  ) {
    return { ok: false, error: t('settings.ownLists.loadMoreFailed') };
  }
  try {
    return {
      ok: true,
      page: await fetchOwnListPage(kind, { before: cursor.before, beforeId: cursor.beforeId }),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ApiError ? error.message : t('settings.ownLists.loadMoreFailed'),
    };
  }
}

/**
 * Adds a close friend.
 *
 * Separate from `graph-actions.addCloseFriend` because this screen needs the field's own code: the server refuses a
 * non-friend with `NOT_A_FRIEND` on `targetId`, and the screen says that in the reader's language rather than
 * showing a generic validation message.
 */
export async function addCloseFriendFromSettings(targetId: string): Promise<ActionResult> {
  if (!UUID.test(targetId)) {
    return { ok: false, code: 'INVALID' };
  }
  try {
    await api<void>(`/api/v1/graph/close-friends/${targetId}`, {
      method: 'POST',
      noRetry: true,
      expectedStatus: 204,
    });
    revalidatePath('/settings/close-friends');
    return { ok: true };
  } catch (error) {
    if (
      error instanceof ApiError &&
      [400, 401, 403, 404, 422].includes(error.status) &&
      error.code !== 'UNKNOWN'
    ) {
      return {
        ok: false,
        error: error.fieldMessage('targetId') ?? error.message,
        code: error.fieldCode('targetId') ?? error.code,
      };
    }
    return { ok: false, code: 'OUTCOME_UNCONFIRMED' };
  }
}
