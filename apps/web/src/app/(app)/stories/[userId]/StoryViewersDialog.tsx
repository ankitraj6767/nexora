'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { appendStoryViewers, type StoryViewerRow } from '@/lib/story-viewers-receipt';
import { readOwnStoryViewers } from './story-viewers-read';
import { relativeTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { Dialog } from '../../../_ui/Dialog';
import { Avatar } from '../../Avatar';

/** Private current-author list; native cursor is opaque and no total is inferred. */
export function StoryViewersDialog({
  owner,
  storyId,
  createdAt,
  open,
  onClose,
}: {
  owner: string;
  storyId: string;
  createdAt: string;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <Dialog open={open} onClose={onClose} title={t('stories.viewersTitle')}>
      {open ? (
        <StoryViewersList
          key={`${owner}:${storyId}:${createdAt}`}
          owner={owner}
          storyId={storyId}
          createdAt={createdAt}
        />
      ) : null}
    </Dialog>
  );
}

function StoryViewersList({
  owner,
  storyId,
  createdAt,
}: {
  owner: string;
  storyId: string;
  createdAt: string;
}) {
  const { t, formatLocale } = useLocale();
  const viewer = useReactionViewer();
  const retired = useRef(false);
  if (viewer !== owner) retired.current = true;
  const [rows, setRows] = useState<StoryViewerRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [isRetired, setRetired] = useState(false);
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const currentRows = useRef<StoryViewerRow[]>([]);
  const nextCursor = useRef<string | null>(null);
  const seen = useRef(new Set<string>());
  const load = useCallback(
    async (after?: string) => {
      if (
        !alive.current ||
        retired.current ||
        inFlight.current ||
        (after !== undefined && after !== nextCursor.current)
      )
        return;
      const at = generation.current;
      inFlight.current = true;
      setPending(true);
      setError(false);
      const current = () => alive.current && generation.current === at && !retired.current;
      try {
        const result = await readOwnStoryViewers(owner, storyId, createdAt, after);
        if (!current()) return;
        if (result.kind === 'retired') {
          retired.current = true;
          setRetired(true);
          return;
        }
        if (
          result.kind !== 'ready' ||
          result.owner !== owner ||
          result.storyId !== storyId ||
          result.createdAt !== createdAt
        )
          throw new Error('Unavailable current viewer list');
        const value = result.value;
        const combined = after ? appendStoryViewers(currentRows.current, value.items) : value.items;
        if (!combined || (after && value.nextCursor && seen.current.has(value.nextCursor)))
          throw new Error('Inconsistent current viewer page');
        if (!after) seen.current.clear();
        if (value.nextCursor) seen.current.add(value.nextCursor);
        currentRows.current = combined;
        nextCursor.current = value.nextCursor;
        setRows(combined);
        setCursor(value.nextCursor);
      } catch {
        if (current()) {
          // Retire the previously displayed private rows on an uncertain read. Retry begins
          // with a fresh first page (including invalid/expired cursor), never old cached rows.
          currentRows.current = [];
          nextCursor.current = null;
          seen.current.clear();
          setRows(null);
          setCursor(null);
          setError(true);
        }
      } finally {
        if (alive.current && generation.current === at) {
          inFlight.current = false;
          setPending(false);
        }
      }
    },
    [owner, storyId, createdAt],
  );

  useEffect(() => {
    alive.current = true;
    const at = generation.current;
    void load();
    return () => {
      alive.current = false;
      generation.current = at + 1;
      inFlight.current = false;
    };
  }, [load]);
  if (retired.current || isRetired) return <p role="alert">{t('stories.storyScopeChanged')}</p>;
  if (error) {
    return (
      <div role="alert" className="space-y-8 text-center">
        <p className="text-sm text-text">{t('stories.viewersError')}</p>
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending}
          onClick={() => void load()}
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
                    prefetch={false}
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
            onClick={() => void load(cursor)}
          >
            {pending ? t('common.loading') : t('stories.loadMore')}
          </button>
        </div>
      ) : null}
    </>
  );
}
