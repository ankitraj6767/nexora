'use client';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { reconcilePageFollowers } from '../page-manage-actions';
import { usePageInsightsControls } from './PageInsightsScope';
import { exactReconcileReceipt, type PageInsightsScope } from '@/lib/page-insights-receipt';
/** No guessed count or retry: a native exact receipt retires the old chart until a fresh read. */
export function ReconcileButton({ scope }: { scope: PageInsightsScope }) {
  const t = useT(),
    controls = usePageInsightsControls();
  const [error, setError] = useState<string | null>(null),
    [pending, setPending] = useState(false);
  const run = async () => {
    if (!controls?.begin()) return;
    setError(null);
    setPending(true);
    try {
      const result = await reconcilePageFollowers(scope);
      const receipt = result.ok ? exactReconcileReceipt(result.receipt) : null;
      if (receipt || result.unconfirmed || result.ok) {
        controls.settle(receipt);
        return;
      }
      setError(result.error ?? t('pages.insights.reconcileError'));
      controls.release();
    } catch {
      controls.settle(null);
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="space-y-4">
      <button
        type="button"
        className="nx-btn-secondary"
        disabled={!controls?.ready || pending}
        onClick={() => {
          void run();
        }}
      >
        <span aria-live="polite">
          {pending ? t('pages.insights.reconciling') : t('pages.insights.reconcile')}
        </span>
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
