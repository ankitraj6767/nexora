'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { absoluteTime } from '@/lib/format';
import { PersonRow } from '../PersonRow';
import { loadOwnListPage, removeOwnListAccount } from './own-list-actions';
import type { OwnListScope } from './own-list-scope';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
import type { OwnListCursor, OwnListKind, OwnListRow } from './own-lists';

/**
 * The rows of one of the caller's own lists, the undo control on each, and "Load more" beneath them.
 *
 * <h2>Confirmed-only</h2>
 * Keep the owned row until the exact current owner mutation is confirmed. An uncertain
 * outcome cannot be repeated from this view. A previous in-flight page must not reinsert
 * a confirmed removal or expose rows from a different signed-in owner.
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

export function OwnListRows({
  kind,
  owner,
  initialRows,
  initialNext,
}: {
  kind: OwnListKind;
  owner: OwnListScope;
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
  const pendingRows = useRef(new Set<string>());
  const removed = useRef(new Set<string>());
  const loadLock = useRef(false);
  const retiredRef = useRef(false);
  const [retired, setRetired] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding]);
  const retire = () => {
    retiredRef.current = true;
    if (!mounted.current) return;
    setRetired(true);
    setConfirming(null);
    setStatus('');
    setError(t('settings.ownLists.changeUnconfirmed'));
  };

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
    if (
      retiredRef.current ||
      pendingRows.current.has(row.userId) ||
      removed.current.has(row.userId)
    )
      return;
    pendingRows.current.add(row.userId);
    setError(null);
    setRemoving((current) => new Set(current).add(row.userId));
    try {
      const result = await removeOwnListAccount(owner, kind, row.userId);
      if (!mounted.current || retiredRef.current) return;
      if (!result.ok) {
        if (result.code === 'OUTCOME_UNCONFIRMED') retire();
        else {
          setConfirming(null);
          setError(result.error ?? t(copy.failed));
        }
        return;
      }
      if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
        retire();
        return;
      }
      if (!mounted.current || retiredRef.current) return;
      removed.current.add(row.userId);
      setRows((current) => current.filter((candidate) => candidate.userId !== row.userId));
      setConfirming(null);
      setStatus(t(copy.done, { name: nameOf(row) }));
    } catch {
      retire();
    } finally {
      pendingRows.current.delete(row.userId);
      if (mounted.current)
        setRemoving((current) => {
          const updated = new Set(current);
          updated.delete(row.userId);
          return updated;
        });
    }
  }

  function loadMore() {
    if (!next || loadLock.current || retiredRef.current) return;
    loadLock.current = true;
    const cursor = next;
    setError(null);
    startLoading(async () => {
      try {
        const result = await loadOwnListPage(owner, kind, cursor);
        if (!mounted.current || retiredRef.current) return;
        if (!result.ok) {
          if (result.code === 'OUTCOME_UNCONFIRMED') retire();
          else setError(result.error);
          return;
        }
        if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
          retire();
          return;
        }
        if (!mounted.current || retiredRef.current) return;
        const seen = new Set([...rows.map((row) => row.userId), ...removed.current]);
        const fresh = result.page.rows.filter((row) => {
          if (seen.has(row.userId)) return false;
          seen.add(row.userId);
          return true;
        });
        if (fresh.length > 0) {
          focusUserId.current = fresh[0]?.userId ?? null;
          setRows((current) => {
            const ids = new Set(current.map((row) => row.userId));
            const additions = fresh.filter(
              (row) => !ids.has(row.userId) && !removed.current.has(row.userId),
            );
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
      } catch {
        retire();
      } finally {
        loadLock.current = false;
      }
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

      {retired ? (
        <a
          href={
            kind === 'muted'
              ? '/settings/muted'
              : kind === 'restricted'
                ? '/settings/restricted'
                : '/settings/close-friends'
          }
          className="nx-btn-secondary"
        >
          {t('settings.ownLists.reviewList')}
        </a>
      ) : null}
      {rows.length > 0 && !retired ? (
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
                        disabled={retired || removing.has(row.userId)}
                        className="nx-btn-secondary px-12 text-xs"
                      >
                        {removing.has(row.userId) ? t(copy.undoing) : t(copy.undo)}
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={retired || removing.has(row.userId)}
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

      {next && !retired ? (
        <div className="flex justify-center pb-24">
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={loadMore}
            disabled={loading || retired}
            aria-disabled={loading || retired}
            aria-busy={loading}
          >
            {loading ? t('common.loading') : t('graphList.loadMore')}
          </button>
        </div>
      ) : rows.length === 0 && !retired ? (
        // Everything on the list was undone from this screen.
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t(copy.empty)}</h2>
        </div>
      ) : rows.length > initialRows.length && !retired ? (
        <p className="pb-24 text-center text-xs text-text-subtle">{t('graphList.end')}</p>
      ) : null}
    </>
  );
}
