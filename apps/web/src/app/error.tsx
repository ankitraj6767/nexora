'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { useT } from '@/i18n/client';

/**
 * The error state for every screen that has no more specific one.
 *
 * Reached when the API is unreachable or answers with a server error while a page renders. Offers a retry
 * rather than a sign-out: an outage is not a reason to end anybody's session. `digest` is the id Next logs
 * the server-side error under, shown so a user can quote it — the message itself is never rendered, because
 * a server error's message is not written for users and may carry internals.
 */
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useT();
  useEffect(() => {
    // Client-side only, and without the message body: the server has already logged the real error.
    console.error('Render failed', error.digest ?? '');
  }, [error]);

  const offline = typeof navigator !== 'undefined' && !navigator.onLine;

  return (
    <div className="mx-auto max-w-md px-16 py-48">
      <div role="alert" className="nx-card p-24">
        <h1 className="text-lg">{offline ? t('errors.offlineTitle') : t('errors.title')}</h1>
        <p className="mt-8 text-sm text-text-muted">
          {offline ? t('errors.offlineBody') : t('errors.body')}
        </p>
        {error.digest ? (
          <p className="mt-8 text-xs text-text-subtle">
            {t('errors.reference', { digest: error.digest })}
          </p>
        ) : null}
        <div className="mt-16 flex gap-8">
          <button type="button" className="nx-btn-primary" onClick={reset}>
            {t('common.retry')}
          </button>
          <Link href="/feed" className="nx-btn-secondary">
            {t('errors.goToFeed')}
          </Link>
        </div>
      </div>
    </div>
  );
}
