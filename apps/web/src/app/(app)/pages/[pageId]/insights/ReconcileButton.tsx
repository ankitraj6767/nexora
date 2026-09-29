'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { reconcilePageFollowers } from '../page-manage-actions';

/**
 * Recount the page's followers from the follow rows. Admin only on the server. The outcome is the server's
 * receipt, said in words: already correct, or corrected by how many.
 */
export function ReconcileButton({ pageId }: { pageId: string }) {
  const t = useT();
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="space-y-4">
      <button
        type="button"
        className="nx-btn-secondary"
        disabled={pending}
        onClick={() => {
          setError(null);
          setMessage(null);
          startTransition(async () => {
            const result = await reconcilePageFollowers(pageId);
            if (!result.ok || !result.receipt) {
              setError(result.error ?? t('pages.insights.reconcileError'));
              return;
            }
            setMessage(
              result.receipt.alreadyCorrect
                ? t('pages.insights.reconcileOk')
                : t('pages.insights.reconcileFixed', { count: Math.abs(result.receipt.drift) }),
            );
            router.refresh();
          });
        }}
      >
        <span aria-live="polite">
          {pending ? t('pages.insights.reconciling') : t('pages.insights.reconcile')}
        </span>
      </button>
      {message ? (
        <p aria-live="polite" className="text-xs text-text-muted">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
