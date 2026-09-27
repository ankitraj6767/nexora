'use client';

import Link from 'next/link';
import { useEffect, useState, useTransition } from 'react';
import { relativeTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { Dialog } from '../../../_ui/Dialog';
import { Avatar } from '../../Avatar';
import { storyViewers, type StoryViewerRow } from '../../stories-actions';

/**
 * The author's list of who viewed a story, newest first, paged by the server's cursor.
 *
 * A viewer whose profile is gone arrives without a handle and is named "Someone" without a link, rather than
 * being dropped — the count above the list includes them, and a list shorter than its count with no
 * explanation reads as a bug.
 */
export function StoryViewersDialog({
  storyId,
  count,
  open,
  onClose,
}: {
  storyId: string;
  count: number;
  open: boolean;
  onClose: () => void;
}) {
  const { t, formatLocale } = useLocale();
  const [rows, setRows] = useState<StoryViewerRow[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // A different frame is a different list.
  useEffect(() => {
    setRows(null);
    setCursor(undefined);
    setError(null);
  }, [storyId]);

  const load = (after?: string) => {
    setError(null);
    startTransition(async () => {
      const result = await storyViewers(storyId, after);
      if (!result.ok) {
        setError(result.error ?? t('stories.viewersError'));
        return;
      }
      setRows((current) => [...(after ? (current ?? []) : []), ...(result.items ?? [])]);
      setCursor(result.nextCursor);
    });
  };

  useEffect(() => {
    if (open && rows === null && !pending && error === null) {
      load();
    }
    // `load` is stable in effect; re-running on its identity would refetch every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, rows, storyId]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('stories.viewersTitle')}
      description={t('stories.viewersCount', { count })}
    >
      {error ? (
        <div role="alert" className="space-y-8 text-center">
          <p className="text-sm text-text">{error}</p>
          <button type="button" className="nx-btn-secondary" onClick={() => load(cursor)}>
            {t('common.retry')}
          </button>
        </div>
      ) : rows === null ? (
        <div className="space-y-8" aria-busy="true">
          <span className="sr-only">{t('common.loading')}</span>
          <div className="nx-skeleton h-40 w-full" />
          <div className="nx-skeleton h-40 w-full" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-center text-sm text-text-muted">{t('stories.viewersEmpty')}</p>
      ) : (
        <>
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const name = row.displayName ?? (row.handle ? `@${row.handle}` : t('common.someone'));
              const body = (
                <>
                  <Avatar displayName={name} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text">{name}</span>
                    <span className="block truncate text-xs text-text-muted">
                      <time dateTime={row.viewedAt}>
                        {relativeTime(row.viewedAt, formatLocale)}
                      </time>
                      {row.completed ? ` · ${t('stories.watchedAll')}` : ''}
                    </span>
                  </span>
                </>
              );
              return (
                <li key={`${row.userId}-${row.viewedAt}`}>
                  {row.handle ? (
                    <Link
                      href={`/u/${row.handle}`}
                      className="nx-focusable flex items-center gap-8 rounded-md p-8 hover:bg-surface-hover"
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className="flex items-center gap-8 p-8">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {cursor ? (
            <div className="mt-12 text-center">
              <button
                type="button"
                className="nx-btn-secondary"
                disabled={pending}
                onClick={() => load(cursor)}
              >
                {pending ? t('common.loading') : t('stories.loadMore')}
              </button>
            </div>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
