'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { PersonRow } from '../../PersonRow';
import type { GraphCursor, GraphListKind, GraphRow } from './graph-list';
import { loadGraphPage } from './graph-list-actions';
import { GraphInlineFollow } from './GraphInlineFollow';

/**
 * The rows of a graph list, and "Load more" beneath them.
 *
 * <h2>Keyboard and focus</h2>
 * New rows are appended to the same list, and focus moves to the first of them. Leaving it on the button would
 * put a keyboard user back at the bottom with fifty unseen rows above; and at the end the button disappears,
 * which would otherwise drop focus to the document. The row takes focus through `tabIndex={-1}`, so it is
 * focusable by script without becoming an extra tab stop.
 *
 * A polite status line says how many rows arrived (or that the list is complete), because a focus move on its
 * own does not tell a screen-reader user that anything was loaded.
 */
export function GraphListRows({
  list,
  userId,
  viewerId,
  reviewHref,
  initialRows,
  initialNext,
  initialProbeUnavailable = false,
  sinceLabel,
}: {
  list: GraphListKind;
  userId: string;
  viewerId?: string;
  reviewHref?: string;
  initialRows: GraphRow[];
  initialNext: GraphCursor | null;
  initialProbeUnavailable?: boolean;
  sinceLabel: string;
}) {
  const t = useT();
  const [rows, setRows] = useState(initialRows);
  const [next, setNext] = useState(initialNext);
  const [error, setError] = useState<string | null>(
    initialProbeUnavailable ? t('graphList.loadMoreFailed') : null,
  );
  const [status, setStatus] = useState('');
  const [pending, startTransition] = useTransition();
  const listRef = useRef<HTMLUListElement>(null);
  /** Index of the row to focus after the next render, or null. */
  const focusIndex = useRef<number | null>(null);

  useEffect(() => {
    const index = focusIndex.current;
    if (index === null) {
      return;
    }
    focusIndex.current = null;
    const row = listRef.current?.children.item(index);
    if (row instanceof HTMLElement) {
      row.focus();
    }
  }, [rows]);

  function loadMore() {
    if (!next || pending) {
      return;
    }
    const cursor = next;
    setError(null);
    startTransition(async () => {
      const result = await loadGraphPage(list, userId, cursor);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // Keyset paging cannot repeat a row, but a list edited between two pages is cheap to guard against.
      const seen = new Set(rows.map((row) => row.userId));
      const fresh = result.page.rows.filter((row) => !seen.has(row.userId));
      if (fresh.length > 0) {
        focusIndex.current = rows.length;
        setRows([...rows, ...fresh]);
      }
      setNext(result.page.next);
      if (result.page.probeUnavailable) setError(t('graphList.loadMoreFailed'));
      setStatus(
        fresh.length > 0
          ? t(result.page.next ? 'graphList.loaded' : 'graphList.loadedEnd', {
              count: fresh.length,
            })
          : result.page.next
            ? ''
            : t('graphList.end'),
      );
    });
  }

  return (
    <>
      <ul ref={listRef} className="nx-card divide-y divide-border">
        {rows.map((row) => (
          <li key={row.userId} tabIndex={-1} className="nx-focusable">
            <PersonRow
              summary={row.summary}
              since={row.since}
              sinceLabel={sinceLabel}
              stackActionOnMobile={Boolean(
                viewerId &&
                  reviewHref &&
                  row.summary?.userId === row.userId &&
                  row.userId !== viewerId,
              )}
              action={
                viewerId &&
                reviewHref &&
                row.summary?.userId === row.userId &&
                row.userId !== viewerId ? (
                  <GraphInlineFollow
                    owner={viewerId}
                    targetId={row.userId}
                    listOwnerId={userId}
                    list={list}
                    reviewHref={reviewHref}
                    personLabel={row.summary.displayName ?? row.summary.handle}
                  />
                ) : undefined
              }
            />
          </li>
        ))}
      </ul>
      <p role="status" className="sr-only">
        {status}
      </p>
      {error ? (
        <p role="alert" className="text-center text-sm text-danger">
          {error}
        </p>
      ) : null}
      {next ? (
        <div className="flex justify-center pb-24">
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={loadMore}
            // aria-disabled rather than disabled: disabling the focused button would drop focus to the
            // document while the page loads, and on a failure it would not come back.
            aria-disabled={pending}
            aria-busy={pending}
          >
            {pending ? t('common.loading') : t('graphList.loadMore')}
          </button>
        </div>
      ) : rows.length > initialRows.length ? (
        <p className="pb-24 text-center text-xs text-text-subtle">{t('graphList.end')}</p>
      ) : null}
    </>
  );
}
