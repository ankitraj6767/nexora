import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { DataRequestView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { ExportPanel } from './ExportPanel';
import { DangerZone } from './DangerZone';

export const metadata: Metadata = { title: 'Account and data' };

/**
 * Account and data: export, deactivate, delete.
 *
 * <h2>The pending-deletion banner is rendered from the request list, not from account state</h2>
 * Signing in does not cancel a scheduled deletion, so an account can be perfectly usable and still be on
 * its way out. `GET /users/me/data-requests` is the only surface that reports it, which is why this page
 * reads it first and puts the cancel affordance at the top rather than in the danger zone at the bottom.
 */
export default async function AccountSettingsPage() {
  let requests: DataRequestView[] | null = null;
  let error: string | null = null;

  try {
    requests = await api<DataRequestView[]>('/api/v1/users/me/data-requests');
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : 'We could not load your data requests.';
  }

  const pendingDeletion = requests?.find(
    (request) => request.type === 'DELETION' && request.cancellable,
  );
  const exports = (requests ?? []).filter((request) => request.type === 'EXPORT');

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Account and data</h1>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error}</p>
          <Link href="/settings/account" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : null}

      {/*
        First, and prominent. Somebody who scheduled a deletion and changed their mind should not have to
        find this among the other panels — and the grace period is the only window in which it is possible.
      */}
      {pendingDeletion ? (
        <section
          aria-labelledby="pending-deletion"
          className="nx-card border-danger p-16"
          role="alert"
        >
          <h2 id="pending-deletion" className="text-base font-semibold text-danger">
            Your account is scheduled for deletion
          </h2>
          <p className="mt-8 text-sm text-text">
            {pendingDeletion.effectiveAt ? (
              <>
                It becomes permanent on{' '}
                <time
                  dateTime={pendingDeletion.effectiveAt}
                  title={absoluteTime(pendingDeletion.effectiveAt)}
                  className="font-semibold"
                >
                  {absoluteTime(pendingDeletion.effectiveAt)}
                </time>
                . Until then you can call it off.
              </>
            ) : (
              'You can still call it off.'
            )}
          </p>
          <p className="mt-8 text-xs text-text-muted">
            Signing in does not cancel a deletion. You have to cancel it here.
          </p>
          <DangerZone mode="cancel-deletion" />
        </section>
      ) : null}

      <ExportPanel requests={exports} />

      <section aria-labelledby="danger" className="space-y-8">
        <h2 id="danger" className="text-base font-semibold">
          Deactivate or delete
        </h2>

        <div className="nx-card p-16">
          <h3 className="text-sm font-semibold text-text">Deactivate</h3>
          <p className="mt-4 text-xs text-text-muted">
            Hides your profile and posts and signs you out everywhere. Nothing is deleted, and
            signing back in reactivates the account.
          </p>
          <DangerZone mode="deactivate" />
        </div>

        {!pendingDeletion ? (
          <div className="nx-card border-danger p-16">
            <h3 className="text-sm font-semibold text-danger">Delete account</h3>
            <p className="mt-4 text-xs text-text-muted">
              Deactivates immediately and schedules permanent deletion after a grace period. You can
              cancel during that window. Requires your password.
            </p>
            <p className="mt-4 text-xs text-text-subtle">
              Download your data first if you want it — the export stays available for a limited
              time after deletion is requested, but not forever.
            </p>
            <DangerZone mode="delete" />
          </div>
        ) : null}
      </section>

      {/*
        Stated rather than silently absent. These are real, documented gaps rather than things this screen
        chose not to show, and somebody reading a privacy screen deserves to know which is which.
      */}
      <section aria-labelledby="data-notes" className="space-y-4">
        <h2 id="data-notes" className="text-base font-semibold">
          What is not here
        </h2>
        <ul className="nx-card divide-y divide-border text-xs text-text-muted">
          <li className="p-12">
            Your email address is changed under{' '}
            <Link href="/settings/security" className="text-accent-text hover:underline">
              Security
            </Link>
            . Adding a phone number is not available yet.
          </li>
          <li className="p-12">
            Deletion removes your content and anonymises what has to be retained. Backups are on
            their own retention schedule, so a copy can persist there briefly after deletion
            completes.
          </li>
        </ul>
      </section>

      {requests && requests.length > 0 ? (
        <section aria-labelledby="history" className="space-y-8">
          <h2 id="history" className="text-base font-semibold">
            Request history
          </h2>
          <ul className="nx-card divide-y divide-border">
            {requests.map((request) => (
              <li key={request.requestId} className="flex items-center justify-between gap-8 p-12">
                <span className="min-w-0">
                  <span className="block text-sm text-text">
                    {request.type === 'EXPORT' ? 'Data export' : 'Account deletion'}
                  </span>
                  <span className="block text-xs text-text-muted">
                    {request.status}
                    {request.failureReason ? ` — ${request.failureReason}` : ''}
                  </span>
                </span>
                <time
                  dateTime={request.createdAt}
                  title={absoluteTime(request.createdAt)}
                  className="shrink-0 text-xs text-text-muted"
                >
                  {relativeTime(request.createdAt)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
