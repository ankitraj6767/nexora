'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { clearSearchHistory } from './search-actions';

type Phase = 'idle' | 'confirm' | 'working' | 'confirmed' | 'unconfirmed';

/** Own private recent-search section. Once a clear is attempted, the old private list is retired
 * until a fresh authorized document read, even if the destructive receipt was lost. */
export function RecentHistory({
  owner,
  reviewHref,
  hasRows,
  children,
}: {
  owner: string;
  reviewHref: string;
  hasRows: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const currentViewer = useReactionViewer();
  const initialOwner = useRef(owner);
  const retired = useRef(false);
  if (initialOwner.current !== owner || currentViewer !== owner) retired.current = true;
  const [mounted, setMounted] = useState(false);
  const alive = useRef(false);
  const lock = useRef(false);
  const [phase, setPhase] = useState<Phase>('idle');
  useEffect(() => {
    alive.current = true;
    setMounted(true);
    return () => {
      alive.current = false;
    };
  }, []);

  function clear() {
    if (!mounted || retired.current || lock.current || phase !== 'confirm') return;
    lock.current = true;
    setPhase('working');
    void (async () => {
      try {
        const receipt = await clearSearchHistory(owner);
        if (!alive.current || retired.current) return;
        if (receipt?.kind === 'scope-changed') {
          retired.current = true;
          setPhase('unconfirmed');
        } else {
          setPhase(receipt?.kind === 'confirmed' ? 'confirmed' : 'unconfirmed');
        }
      } catch {
        if (alive.current && !retired.current) setPhase('unconfirmed');
      }
    })();
  }
  const showRows = !retired.current && (phase === 'idle' || phase === 'confirm');
  return (
    <section aria-labelledby="recent-heading" className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-8">
        <h2 id="recent-heading" className="text-base font-semibold">
          {t('search.recent')}
        </h2>
        {showRows && hasRows && phase === 'idle' ? (
          <button
            type="button"
            disabled={!mounted}
            onClick={() => {
              if (mounted && !retired.current && !lock.current) setPhase('confirm');
            }}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('search.clearHistory')}
          </button>
        ) : null}
      </div>
      {showRows && phase === 'confirm' ? (
        <div className="nx-card space-y-8 p-12">
          <p className="text-sm text-text">{t('search.clearConfirm')}</p>
          <div className="flex flex-wrap justify-end gap-4">
            <button
              type="button"
              onClick={() => {
                if (!retired.current && !lock.current) setPhase('idle');
              }}
              className="nx-btn-ghost px-12 text-xs"
            >
              {t('search.keepIt')}
            </button>
            <button
              type="button"
              onClick={clear}
              disabled={!mounted}
              className="nx-btn-danger px-12 text-xs"
            >
              {t('search.clear')}
            </button>
          </div>
        </div>
      ) : null}
      {showRows ? (
        hasRows ? (
          children
        ) : (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t('search.historyEmpty')}
          </p>
        )
      ) : (
        <div
          role={
            !retired.current && (phase === 'working' || phase === 'confirmed') ? 'status' : 'alert'
          }
          className="nx-card space-y-8 p-16"
        >
          <p className="text-sm text-text">
            {t(
              retired.current
                ? 'search.historyUnavailable'
                : phase === 'working'
                  ? 'search.clearing'
                  : phase === 'confirmed'
                    ? 'search.historyClearConfirmed'
                    : 'search.historyClearUnconfirmed',
            )}
          </p>
          {phase !== 'working' || retired.current ? (
            <a href={reviewHref} className="nx-btn-secondary">
              {t('search.reviewHistory')}
            </a>
          ) : null}
        </div>
      )}
    </section>
  );
}
