'use client';

import { useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { clearSearchHistory } from './search-actions';

/**
 * Clears the caller's search history.
 *
 * <h2>Why this is a first-class control and not buried in settings</h2>
 * A search history is frequently the most sensitive thing this platform holds about somebody — people
 * search for illnesses, for lawyers, for their exes. The server treats it accordingly: no staff role can
 * read one, and clearing it is its own endpoint rather than a side effect of deleting the account. Putting
 * the control next to the list it erases is the interface honouring that.
 *
 * Confirmed before acting, because it is irreversible and the list it destroys is the only copy.
 */
export function ClearHistory() {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function clear() {
    setError(null);
    startTransition(async () => {
      const result = await clearSearchHistory();
      if (result.ok) {
        setConfirming(false);
      } else {
        setError(result.error ?? t('search.clearFailed'));
      }
    });
  }

  if (confirming) {
    return (
      <div className="flex flex-col items-end gap-4">
        <p aria-live="polite" className="text-xs text-text">
          {t('search.clearConfirm')}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('search.keepIt')}
          </button>
          <button
            type="button"
            onClick={clear}
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            <span aria-live="polite">{isPending ? t('search.clearing') : t('search.clear')}</span>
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
    <button
      type="button"
      onClick={() => setConfirming(true)}
      className="nx-btn-ghost px-12 text-xs"
    >
      {t('search.clearHistory')}
    </button>
  );
}
