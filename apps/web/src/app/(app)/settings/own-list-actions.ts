'use server';

import { api, ApiError } from '@/lib/api';
import { getT } from '@/i18n/server';
import type { ActionResult } from '../actions';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
import type { OwnListScope } from './own-list-scope';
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

export type OwnListPageResult =
  | { ok: true; page: OwnListPage }
  | { ok: false; error: string; code?: 'OUTCOME_UNCONFIRMED' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: readonly OwnListKind[] = ['muted', 'restricted', 'closeFriends'];

export async function loadOwnListPage(
  owner: OwnListScope,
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
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok)
      return {
        ok: false,
        error: t('settings.ownLists.changeUnconfirmed'),
        code: 'OUTCOME_UNCONFIRMED',
      };
    const page = await fetchOwnListPage(kind, { before: cursor.before, beforeId: cursor.beforeId });
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok)
      return {
        ok: false,
        error: t('settings.ownLists.changeUnconfirmed'),
        code: 'OUTCOME_UNCONFIRMED',
      };
    return { ok: true, page };
  } catch (error) {
    if (error instanceof ApiError && [401, 403].includes(error.status))
      return {
        ok: false,
        error: t('settings.ownLists.changeUnconfirmed'),
        code: 'OUTCOME_UNCONFIRMED',
      };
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
const unconfirmed = { ok: false, code: 'OUTCOME_UNCONFIRMED' } as const;
type MutableKind = OwnListKind | 'blocked';

export async function removeOwnListAccount(
  owner: OwnListScope,
  kind: MutableKind,
  targetId: string,
): Promise<ActionResult> {
  if (typeof targetId !== 'string' || !UUID.test(targetId) || ![...KINDS, 'blocked'].includes(kind))
    return unconfirmed;
  try {
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return unconfirmed;
    const path =
      kind === 'blocked'
        ? `/api/v1/graph/blocks/${targetId}`
        : kind === 'muted'
          ? `/api/v1/graph/mutes/${targetId}`
          : kind === 'restricted'
            ? `/api/v1/graph/restrictions/${targetId}`
            : `/api/v1/graph/close-friends/${targetId}`;
    await api<void>(path, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    // The exact own native DELETE is idempotent. A profile-gated relationship is not an
    // own-list authority, and absence from a bounded page cannot verify removal.
    return (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok
      ? { ok: true }
      : unconfirmed;
  } catch {
    return unconfirmed;
  }
}

export async function addCloseFriendFromSettings(
  owner: OwnListScope,
  targetId: string,
): Promise<ActionResult> {
  if (typeof targetId !== 'string' || !UUID.test(targetId)) return { ok: false, code: 'INVALID' };
  try {
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return unconfirmed;
    await api<void>(`/api/v1/graph/close-friends/${targetId}`, {
      method: 'POST',
      noRetry: true,
      rejectRedirect: true,
      expectedStatus: 204,
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      [400, 404, 422].includes(error.status) &&
      error.code !== 'UNKNOWN'
    ) {
      return {
        ok: false,
        error: error.fieldMessage('targetId') ?? error.message,
        code: error.fieldCode('targetId') ?? error.code,
      };
    }
    return unconfirmed;
  }
  try {
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return unconfirmed;
    const page = await fetchOwnListPage('closeFriends', null);
    return page.rows.some((row) => row.userId === targetId) &&
      (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok
      ? { ok: true }
      : unconfirmed;
  } catch {
    return unconfirmed;
  }
}
