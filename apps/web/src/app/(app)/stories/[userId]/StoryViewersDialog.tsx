'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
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
  const { t } = useLocale();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('stories.viewersTitle')}
      description={t('stories.viewersCount', { count })}
    >
      {open ? <StoryViewersList key={storyId} storyId={storyId} /> : null}
    </Dialog>
  );
}

function StoryViewersList({ storyId }: { storyId: string }) {
  const { t, formatLocale } = useLocale();
  const [rows, setRows] = useState<StoryViewerRow[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [error, setError] = useState<{ text: string; after?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const started = useRef(false);

  const load = useCallback(
    (after?: string) => {
      if (inFlight.current) return;
      inFlight.current = true;
      startTransition(async () => {
        try {
          const result = await storyViewers(storyId, after);
          if (!result.ok || !Array.isArray(result.items)) {
            setError({ text: result.error ?? t('stories.viewersError'), after });
            return;
          }
          const items = result.items;
          setRows((current) => [...(after ? (current ?? []) : []), ...items]);
          setCursor(result.nextCursor);
          setError(null);
        } catch {
          // The browser can lose the Server Action response before an API result exists.
          setError({ text: t('stories.viewersError'), after });
        } finally {
          inFlight.current = false;
        }
      });
    },
    [storyId, t],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    load();
  }, [load]);

  if (error) {
    return (
      <div role="alert" className="space-y-8 text-center">
        <p className="text-sm text-text">{error.text}</p>
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending}
          onClick={() => load(error.after)}
        >
          {pending ? t('common.loading') : t('common.retry')}
        </button>
      </div>
    );
  }

  if (rows === null) {
    return (
      <div className="space-y-8" aria-busy="true">
        <span className="sr-only">{t('common.loading')}</span>
        <div className="nx-skeleton h-40 w-full" />
        <div className="nx-skeleton h-40 w-full" />
      </div>
    );
  }

  return (
    <>
      {rows.length > 0 ? (
        <ul className="divide-y divide-border">
          {rows.map((row) => {
            const name = row.displayName ?? (row.handle ? `@${row.handle}` : t('common.someone'));
            const body = (
              <>
                <Avatar displayName={name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text">{name}</span>
                  <span className="block truncate text-xs text-text-muted">
                    <time dateTime={row.viewedAt}>{relativeTime(row.viewedAt, formatLocale)}</time>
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
      ) : cursor ? null : (
        <p className="text-center text-sm text-text-muted">{t('stories.viewersEmpty')}</p>
      )}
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
  );
}
