'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { useConnectivity } from '../_connectivity/ConnectivityProvider';

/**
 * The shared body of every route segment's `error.tsx` (brief §44).
 *
 * A segment boundary keeps the shell — navigation, header, the offline banner — and replaces only the part of the
 * page that failed, which is the difference between "this list didn't load" and "the app broke". The root
 * `app/error.tsx` stays as the last resort for the few routes without their own.
 *
 * <h2>Retry</h2>
 * `reset()` alone re-renders the client tree with the *same* server payload, so a server component that threw would
 * throw again from cache. `router.refresh()` inside the same transition re-fetches the segment first — the pattern
 * Next documents for server-component errors — and the button says "Trying again…" while it runs.
 *
 * <h2>Reference</h2>
 * `digest` is the id Next logs the server-side error under. A client-thrown error may carry the API's `requestId`
 * instead (an `ApiError` rethrown in the browser). Either is shown so a user can quote it; the message itself never
 * is, because a server error's message is not written for users and may carry internals.
 */
export function SegmentError({
  error,
  reset,
  backHref = '/feed',
}: {
  error: Error & { digest?: string; requestId?: string };
  reset: () => void;
  /** Where the secondary link goes. The feed for signed-in routes; the home page for public ones. */
  backHref?: string;
}) {
  const t = useT();
  const router = useRouter();
  const { online } = useConnectivity();
  const [retrying, startTransition] = useTransition();

  useEffect(() => {
    // Client-side only, and without the message body: the server has already logged the real error.
    console.error('Segment render failed', error.digest ?? error.requestId ?? '');
  }, [error]);

  const reference = error.requestId ?? error.digest;
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });

  return (
    <div role="alert" className="nx-card p-24">
      <h1 className="text-lg">{online ? t('errors.title') : t('errors.offlineTitle')}</h1>
      <p className="mt-8 text-sm text-text-muted">
        {online ? t('errors.body') : t('errors.offlineBody')}
      </p>
      {reference ? (
        <p className="mt-8 text-xs text-text-subtle">
          {t('errors.reference', { digest: reference })}
        </p>
      ) : null}
      <div className="mt-16 flex flex-wrap gap-8">
        <button type="button" className="nx-btn-primary" onClick={retry} disabled={retrying}>
          <span aria-live="polite">{retrying ? t('routeStates.retrying') : t('common.retry')}</span>
        </button>
        <Link href={backHref} className="nx-btn-secondary">
          {backHref === '/' ? t('errors.goHome') : t('errors.goToFeed')}
        </Link>
      </div>
    </div>
  );
}
