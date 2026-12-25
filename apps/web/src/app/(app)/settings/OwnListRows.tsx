'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { absoluteTime } from '@/lib/format';
import type { ActionResult } from '../actions';
import { removeCloseFriend, unmute, unrestrict } from '../graph-actions';
import { PersonRow } from '../PersonRow';
import { loadOwnListPage } from './own-list-actions';
import type { OwnListCursor, OwnListKind, OwnListRow } from './own-lists';

/**
 * The rows of one of the caller's own lists, the undo control on each, and "Load more" beneath them.
 *
 * <h2>Confirmed, then optimistic, then rolled back if the server says no</h2>
 * Each undo is confirmed inline first, because every one of them re-exposes the caller to somebody they chose to
 * hear less from (or, for close friends, stops sharing with somebody they chose). Once confirmed, the row leaves
 * the list immediately; if the server refuses, it goes back in its original place with the server's reason. The
 * row is keyed by `userId` from the list, never by anything hydration returned, so the control works on a row
 * whose name was withheld.
 *
 * <h2>Keyboard and focus</h2>
 * As `GraphListRows`: appended rows take focus, and a polite status line says what happened, including after a
 * removal, since the row that had focus is gone.
 */

const COPY = {
  muted: {
    since: 'settings.mutedPage.since',
    undo: 'settings.mutedPage.unmute',
    undoing: 'settings.mutedPage.unmuting',
    confirm: 'settings.mutedPage.confirm',
    keep: 'settings.mutedPage.keep',
    done: 'settings.mutedPage.done',
    failed: 'settings.mutedPage.failed',
    empty: 'settings.mutedPage.empty',
  },
  restricted: {
    since: 'settings.restrictedPage.since',
    undo: 'settings.restrictedPage.unrestrict',
    undoing: 'settings.restrictedPage.unrestricting',
    confirm: 'settings.restrictedPage.confirm',
    keep: 'settings.restrictedPage.keep',
    done: 'settings.restrictedPage.done',
    failed: 'settings.restrictedPage.failed',
    empty: 'settings.restrictedPage.empty',
  },
  closeFriends: {
    since: 'settings.closeFriendsPage.since',
    undo: 'settings.closeFriendsPage.remove',
    undoing: 'settings.closeFriendsPage.removing',
    confirm: 'settings.closeFriendsPage.confirm',
    keep: 'settings.closeFriendsPage.keep',
    done: 'settings.closeFriendsPage.done',
    failed: 'settings.closeFriendsPage.failed',
    empty: 'settings.closeFriendsPage.empty',
  },
} as const satisfies Record<OwnListKind, Record<string, MessageKey>>;

const SCOPE_LABEL = {
  ALL: 'settings.mutedPage.scopeALL',
  FEED: 'settings.mutedPage.scopeFEED',
  NOTIFICATIONS: 'settings.mutedPage.scopeNOTIFICATIONS',
} as const satisfies Record<NonNullable<OwnListRow['scope']>, MessageKey>;

function undoAction(kind: OwnListKind, row: OwnListRow): Promise<ActionResult> {
  const handle = row.summary?.handle;
  if (kind === 'muted') {
    return unmute(row.userId, handle);
  }
  if (kind === 'restricted') {
    return unrestrict(row.userId, handle);
  }
  return removeCloseFriend(row.userId, handle);
}

export function OwnListRows({
  kind,
  initialRows,
  initialNext,
}: {
  kind: OwnListKind;
  initialRows: OwnListRow[];
  initialNext: OwnListCursor | null;
}) {
  const t = useT();
  const copy = COPY[kind];
  const [rows, setRows] = useState(initialRows);
  const [next, setNext] = useState(initialNext);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [loading, startLoading] = useTransition();
  const listRef = useRef<HTMLUListElement>(null);
  const focusUserId = useRef<string | null>(null);

  useEffect(() => {
    const id = focusUserId.current;
    if (id === null) {
      return;
    }
    focusUserId.current = null;
    const index = rows.findIndex((candidate) => candidate.userId === id);
    const row = index < 0 ? null : listRef.current?.children.item(index);
    if (row instanceof HTMLElement) {
      row.focus();
    }
  }, [rows]);

  const nameOf = (row: OwnListRow) =>
    row.summary?.displayName ??
    (row.summary ? `@${row.summary.handle}` : t('settings.ownLists.thisAccount'));

  async function undo(row: OwnListRow) {
    setConfirming(null);
    setError(null);
    const index = rows.findIndex((candidate) => candidate.userId === row.userId);
    // Optimistic: out of the list now, back in its place if the server refuses.
    setRows((current) => current.filter((candidate) => candidate.userId !== row.userId));
    setRemoving((current) => new Set(current).add(row.userId));
    setStatus(t(copy.done, { name: nameOf(row) }));

    const result = await undoAction(kind, row);

    setRemoving((current) => {
      const updated = new Set(current);
      updated.delete(row.userId);
      return updated;
    });
    if (!result.ok) {
      setRows((current) => {
        if (current.some((candidate) => candidate.userId === row.userId)) {
          return current;
        }
        const restored = [...current];
        restored.splice(Math.min(Math.max(index, 0), restored.length), 0, row);
        return restored;
      });
      setStatus('');
      setError(result.error ?? t(copy.failed));
    }
  }

  function loadMore() {
    if (!next || loading) {
      return;
    }
    const cursor = next;
    // A page can overlap the already-seen rows, including a confirmed undo still in flight.
    const seen = new Set([...rows.map((row) => row.userId), ...removing]);
    setError(null);
    startLoading(async () => {
      const result = await loadOwnListPage(kind, cursor);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const fresh = result.page.rows.filter((row) => {
        if (seen.has(row.userId)) return false;
        seen.add(row.userId);
        return true;
      });
      if (fresh.length > 0) {
        focusUserId.current = fresh[0]?.userId ?? null;
        // Don't replay the request-time rows: an undo or its refusal may already have updated them.
        setRows((current) => {
          const currentIds = new Set(current.map((row) => row.userId));
          const additions = fresh.filter((row) => !currentIds.has(row.userId));
          return additions.length > 0 ? [...current, ...additions] : current;
        });
      }
      setNext(result.page.next);
      setStatus(
        fresh.length > 0
          ? t(result.page.next ? 'graphList.loaded' : 'graphList.loadedEnd', {
              count: fresh.length,
            })
          : t('graphList.end'),
      );
    });
  }

  return (
    <>
      <p role="status" className="sr-only">
        {status}
      </p>
      {error ? (
        <p role="alert" className="nx-card p-12 text-center text-sm text-danger">
          {error}
        </p>
      ) : null}

      {rows.length > 0 ? (
        <ul ref={listRef} className="nx-card divide-y divide-border">
          {rows.map((row) => {
            // Every row in this list is an authenticated, caller-owned relationship record.
            // Its undo remains available even when the profile was not disclosed.
            const action = (
              <div className="flex flex-col items-end gap-4">
                {kind === 'muted' && row.scope ? (
                  <p className="text-end text-2xs text-text-muted">
                    {t(SCOPE_LABEL[row.scope])}
                    <span aria-hidden="true"> · </span>
                    {row.expiresAt
                      ? t('settings.mutedPage.until', { date: absoluteTime(row.expiresAt) })
                      : t('settings.mutedPage.indefinite')}
                  </p>
                ) : null}
                {confirming === row.userId ? (
                  <>
                    <p aria-live="polite" className="max-w-56 text-end text-xs text-text">
                      {t(copy.confirm, { name: nameOf(row) })}
                    </p>
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => setConfirming(null)}
                        className="nx-btn-ghost px-12 text-xs"
                      >
                        {t(copy.keep)}
                      </button>
                      <button
                        type="button"
                        onClick={() => void undo(row)}
                        disabled={removing.has(row.userId)}
                        className="nx-btn-secondary px-12 text-xs"
                      >
                        {removing.has(row.userId) ? t(copy.undoing) : t(copy.undo)}
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirming(row.userId)}
                    aria-label={`${t(copy.undo)}: ${nameOf(row)}`}
                    className="nx-btn-secondary px-12 text-xs"
                  >
                    {t(copy.undo)}
                  </button>
                )}
              </div>
            );
            return (
              <li key={row.userId} tabIndex={-1} className="nx-focusable">
                <PersonRow
                  summary={row.summary}
                  since={row.since}
                  sinceLabel={t(copy.since)}
                  action={action}
                  unavailableAction={action}
                />
              </li>
            );
          })}
        </ul>
      ) : null}

      {next ? (
        <div className="flex justify-center pb-24">
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={loadMore}
            aria-disabled={loading}
            aria-busy={loading}
          >
            {loading ? t('common.loading') : t('graphList.loadMore')}
          </button>
        </div>
      ) : rows.length === 0 ? (
        // Everything on the list was undone from this screen.
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t(copy.empty)}</h2>
        </div>
      ) : rows.length > initialRows.length ? (
        <p className="pb-24 text-center text-xs text-text-subtle">{t('graphList.end')}</p>
      ) : null}
    </>
  );
}
