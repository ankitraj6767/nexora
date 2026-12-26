'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import type { OwnListScope } from '../own-list-scope';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { PersonRow } from '../../PersonRow';
import { UnblockButton } from './UnblockButton';
import { loadOwnBlocksPage } from './blocked-page-actions';
import type { BlockedPageData } from './blocked-page-read';

export function BlockedRows({ owner, initial }: { owner: OwnListScope; initial: BlockedPageData }) {
  const t = useT();
  const [rows, setRows] = useState(initial.rows);
  const [next, setNext] = useState(initial.next);
  const [error, setError] = useState('');
  const [retired, setRetired] = useState(false);
  const [status, setStatus] = useState('');
  const [pending, startTransition] = useTransition();
  const locked = useRef(false),
    mounted = useRef(true);
  const retiredRef = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const focusIndex = useRef<number | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding]);
  useEffect(() => {
    if (focusIndex.current === null) return;
    const row = listRef.current?.children.item(focusIndex.current);
    focusIndex.current = null;
    if (row instanceof HTMLElement) row.focus();
  }, [rows]);
  function retire() {
    retiredRef.current = true;
    if (mounted.current) {
      setRetired(true);
      setError(t('settings.ownLists.changeUnconfirmed'));
    }
  }
  const more = () => {
    if (!next || locked.current || retiredRef.current) return;
    locked.current = true;
    const edge = next;
    setError('');
    startTransition(async () => {
      try {
        const result = await loadOwnBlocksPage(owner, edge);
        if (!mounted.current) return;
        if (!result.ok) {
          if (result.stale) retire();
          else setError(result.error);
          return;
        }
        if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
          retire();
          return;
        }
        if (!mounted.current) return;
        const seen = new Set(rows.map((row) => row.userId.toLowerCase()));
        const fresh = result.page.rows.filter((row) => !seen.has(row.userId.toLowerCase()));
        if (result.page.rows.length && fresh.length === 0) {
          setError(t('settings.ownLists.loadMoreFailed'));
          return;
        }
        if (fresh.length) focusIndex.current = rows.length;
        setRows((prior) => [...prior, ...fresh]);
        setNext(result.page.next);
        setStatus(
          fresh.length
            ? t(result.page.next ? 'graphList.loaded' : 'graphList.loadedEnd', {
                count: fresh.length,
              })
            : t('graphList.end'),
        );
      } catch {
        retire();
      } finally {
        locked.current = false;
      }
    });
  };
  return (
    <>
      <p role="status" className="sr-only">
        {status}
      </p>
      {error ? (
        <p role="alert" className="nx-card p-12 text-center text-danger">
          {error}
        </p>
      ) : null}
      {retired ? (
        <a href="/settings/blocked" className="nx-btn-secondary">
          {t('settings.ownLists.reviewList')}
        </a>
      ) : (
        <>
          <ul ref={listRef} className="nx-card divide-y divide-border">
            {rows.map((block) => {
              const action = (
                <UnblockButton
                  key={owner.userId + ':' + owner.binding + ':' + block.userId}
                  owner={owner}
                  targetId={block.userId}
                />
              );
              return (
                <li key={block.userId} tabIndex={-1} className="nx-focusable">
                  <PersonRow
                    summary={block.summary}
                    since={block.since}
                    sinceLabel={t('settings.blockedPage.since')}
                    action={action}
                    unavailableAction={action}
                    stackActionOnMobile
                  />
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-text-subtle">{t('settings.blockedPage.footer')}</p>
          {next ? (
            <div className="flex justify-center pb-24">
              <button
                type="button"
                onClick={more}
                disabled={pending}
                aria-busy={pending}
                className="nx-btn-secondary"
              >
                {pending ? t('common.loading') : t('graphList.loadMore')}
              </button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
