'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { removeOwnListAccount } from '../own-list-actions';
import type { OwnListScope } from '../own-list-scope';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';

/**
 * Unblocks one account.
 *
 * <h2>Confirmed, because the consequence is not obvious</h2>
 * Unblocking is technically reversible — you can block again immediately — but the reason for confirming
 * is different: people block to get away from someone, and an accidental unblock restores that person's
 * ability to see and contact them straight away. The confirmation exists for the mis-tap, not for the
 * irreversibility.
 *
 * The copy states what unblocking does *not* do, because the intuition is usually wrong: blocking
 * destroys follow edges in both directions and unblocking does not bring them back.
 */
export function UnblockButton({ targetId, owner }: { targetId: string; owner: OwnListScope }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [retired, setRetired] = useState(false);
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding, targetId]);
  function retire() {
    if (mounted.current) {
      setRetired(true);
      setError(t('settings.ownLists.changeUnconfirmed'));
    }
  }
  function remove() {
    if (locked.current || retired) return;
    locked.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await removeOwnListAccount(owner, 'blocked', targetId);
        if (!mounted.current) return;
        if (!result.ok || !(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
          retire();
          return;
        }
        if (mounted.current) setDone(true);
      } catch {
        retire();
      } finally {
        locked.current = false;
      }
    });
  }
  if (retired)
    return (
      <div role="alert">
        <p>{error}</p>
        <a href="/settings/blocked" className="nx-btn-secondary">
          {t('settings.ownLists.reviewList')}
        </a>
      </div>
    );

  if (done) {
    return (
      <p aria-live="polite" className="text-xs text-text-muted">
        {t('settings.blockedPage.unblocked')}
      </p>
    );
  }

  if (confirming) {
    return (
      <div className="flex min-w-0 max-w-full flex-col items-end gap-4">
        <p aria-live="polite" className="max-w-full break-words text-end text-xs text-text">
          {t('settings.blockedPage.confirm')}
        </p>
        <div className="flex max-w-full flex-wrap items-center justify-end gap-4">
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost max-w-full whitespace-normal px-12 text-xs"
          >
            {t('settings.blockedPage.keep')}
          </button>
          <button
            type="button"
            onClick={remove}
            disabled={isPending}
            className="nx-btn-secondary max-w-full whitespace-normal px-12 text-xs"
          >
            <span aria-live="polite">
              {isPending ? t('settings.blockedPage.unblocking') : t('settings.blockedPage.unblock')}
            </span>
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 max-w-full flex-col items-end gap-4">
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="nx-btn-secondary max-w-full whitespace-normal px-12 text-xs"
      >
        {t('settings.blockedPage.unblock')}
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
