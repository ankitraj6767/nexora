'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { Dialog } from '../_ui/Dialog';
import { Avatar } from '../(app)/Avatar';
import { reactionActors, type ReactorRow } from './post-actions';
import { reactionGlyph, reactionLabel, useReactionTypes } from './reactions';

/**
 * Who reacted to a post, with a tab per reaction type.
 *
 * <h2>Tabs follow the ARIA tabs pattern</h2>
 * `role="tablist"` with roving `tabIndex`: Tab enters the list on the selected tab and leaves it on the next
 * Tab, Left/Right (mirrored in right-to-left) move between tabs and select as they go, Home/End jump. One panel
 * is rendered for the selected tab, labelled by it.
 *
 * <h2>Loaded per tab, on demand, a page at a time</h2>
 * `GET /reactions/POST/{id}/actors/page?type=` per tab, fetched the first time a tab is selected and kept, so
 * moving back and forth does not refetch. "Load more" follows the page's `nextCursor` and appends. The breakdown
 * that decides which tabs exist comes back with the first load; a type nobody used gets no tab, because an empty
 * tab is a click that tells the reader nothing.
 */
type Loaded =
  | {
      people: ReactorRow[];
      hidden: number;
      nextCursor: string | null;
      loadingMore: boolean;
      moreError: string | null;
    }
  | { error: string };

export function ReactionsDialog({
  postId,
  open,
  onClose,
}: {
  postId: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const configured = useReactionTypes();
  const [selected, setSelected] = useState<string>('ALL');
  const [breakdown, setBreakdown] = useState<Record<string, number> | null>(null);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (!open || loaded[selected]) {
      return;
    }
    let cancelled = false;
    const unavailable = (message: string) => {
      setLoaded((current) => ({ ...current, [selected]: { error: message } }));
    };
    void reactionActors(postId, selected === 'ALL' ? null : selected).then(
      (result) => {
        if (cancelled) {
          return;
        }
        if (result.ok && result.people) {
          setLoaded((current) => ({
            ...current,
            [selected]: {
              people: result.people ?? [],
              hidden: result.hidden ?? 0,
              nextCursor: result.nextCursor ?? null,
              loadingMore: false,
              moreError: null,
            },
          }));
          if (result.breakdown) {
            setBreakdown(result.breakdown);
          }
        } else {
          unavailable(result.error ?? t('post.reactionsLoadError'));
        }
      },
      () => {
        // A dropped browser action never returns the usual error receipt.
        if (!cancelled) unavailable(t('post.reactionsLoadError'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, selected, postId, loaded, t]);

  // Configured order first, then anything the server counted that this client does not know about yet.
  const used = breakdown
    ? [
        ...configured.filter((key) => (breakdown[key] ?? 0) > 0),
        ...Object.keys(breakdown).filter(
          (key) => !configured.includes(key) && (breakdown[key] ?? 0) > 0,
        ),
      ]
    : [];
  const tabs = ['ALL', ...used];
  const total = breakdown ? Object.values(breakdown).reduce((sum, n) => sum + n, 0) : undefined;

  const onTabKey = (event: React.KeyboardEvent, index: number) => {
    const rtl = document.documentElement.dir === 'rtl';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
    let next: number | null = null;
    if (event.key === forward) next = (index + 1) % tabs.length;
    if (event.key === backward) next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    const key = tabs[next];
    if (key) {
      setSelected(key);
      tabRefs.current[key]?.focus();
    }
  };

  const current = loaded[selected];

  const loadMore = () => {
    const tab = selected;
    const state = loaded[tab];
    if (!state || 'error' in state || !state.nextCursor || state.loadingMore) {
      return;
    }
    const cursor = state.nextCursor;
    setLoaded((all) => ({ ...all, [tab]: { ...state, loadingMore: true, moreError: null } }));
    void reactionActors(postId, tab === 'ALL' ? null : tab, cursor).then(
      (result) => {
        setLoaded((all) => {
          const before = all[tab];
          if (!before || 'error' in before) {
            return all;
          }
          if (!result.ok || !result.people) {
            return {
              ...all,
              [tab]: {
                ...before,
                loadingMore: false,
                moreError: result.error ?? t('post.reactionsLoadError'),
              },
            };
          }
          // A reaction changed between pages can repeat somebody; the list keeps the first sighting.
          const seen = new Set(before.people.map((person) => person.userId));
          return {
            ...all,
            [tab]: {
              people: [
                ...before.people,
                ...result.people.filter((person) => !seen.has(person.userId)),
              ],
              hidden: before.hidden + (result.hidden ?? 0),
              nextCursor: result.nextCursor ?? null,
              loadingMore: false,
              moreError: null,
            },
          };
        });
      },
      () => {
        // A rejected browser action has no failure receipt; keep the same page and cursor retryable.
        setLoaded((all) => {
          const before = all[tab];
          if (!before || 'error' in before || !before.loadingMore || before.nextCursor !== cursor)
            return all;
          return {
            ...all,
            [tab]: { ...before, loadingMore: false, moreError: t('post.reactionsLoadError') },
          };
        });
      },
    );
  };

  return (
    <Dialog open={open} onClose={onClose} title={t('post.reactionsDialog')}>
      <div
        role="tablist"
        aria-label={t('post.reactionsDialog')}
        className="mb-12 flex flex-wrap gap-4 border-b border-border"
      >
        {tabs.map((key, index) => {
          const isSelected = key === selected;
          const count = key === 'ALL' ? total : breakdown?.[key];
          const label = key === 'ALL' ? t('post.allReactions') : reactionLabel(t, key);
          return (
            <button
              key={key}
              ref={(element) => {
                tabRefs.current[key] = element;
              }}
              type="button"
              role="tab"
              id={`reactions-tab-${key}`}
              aria-selected={isSelected}
              aria-controls={`reactions-panel-${key}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setSelected(key)}
              onKeyDown={(event) => onTabKey(event, index)}
              className={`nx-focusable -mb-1 flex min-h-tap items-center gap-4 rounded-t-md border-b-2 px-12 text-sm font-medium ${
                isSelected
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {key === 'ALL' ? null : <span aria-hidden="true">{reactionGlyph(t, key)}</span>}
              <span>{label}</span>
              {count !== undefined ? (
                <span className="text-xs text-text-muted">{count}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`reactions-panel-${selected}`}
        aria-labelledby={`reactions-tab-${selected}`}
        aria-busy={!current}
      >
        {!current ? (
          <ul className="space-y-8" aria-label={t('common.loading')}>
            {[0, 1, 2].map((row) => (
              <li key={row} className="flex items-center gap-8">
                <div className="nx-skeleton size-32 rounded-full" />
                <div className="nx-skeleton h-16 w-1/2" />
              </li>
            ))}
          </ul>
        ) : 'error' in current ? (
          <div role="alert" className="space-y-8 text-center">
            <p className="text-sm text-text">{current.error}</p>
            <button
              type="button"
              className="nx-btn-secondary"
              onClick={() =>
                setLoaded((all) => {
                  const next = { ...all };
                  delete next[selected];
                  return next;
                })
              }
            >
              {t('common.retry')}
            </button>
          </div>
        ) : current.people.length === 0 && current.hidden === 0 ? (
          <p className="text-center text-sm text-text-muted">{t('post.reactionsEmpty')}</p>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {current.people.map((person) => (
                <li key={person.userId}>
                  <Link
                    href={`/u/${person.handle}`}
                    className="nx-focusable flex items-center gap-8 rounded-md p-8 hover:bg-surface-hover"
                  >
                    <Avatar displayName={person.name} size="sm" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-text">
                        {person.name}
                      </span>
                      <span className="block truncate text-xs text-text-muted">
                        @{person.handle}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {current.hidden > 0 ? (
              <p className="mt-8 text-xs text-text-subtle">{t('post.reactionsHidden')}</p>
            ) : null}
            {current.moreError ? (
              <p role="alert" className="mt-8 text-xs text-danger">
                {current.moreError}
              </p>
            ) : null}
            {current.nextCursor ? (
              <div className="mt-8 text-center">
                <button
                  type="button"
                  className="nx-btn-secondary"
                  onClick={loadMore}
                  disabled={current.loadingMore}
                >
                  <span aria-live="polite">
                    {current.loadingMore ? t('common.loading') : t('post.reactionsLoadMore')}
                  </span>
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
