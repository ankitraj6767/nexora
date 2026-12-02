import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import type { DataRequestView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { ExportPanel } from './ExportPanel';
import { DangerZone } from './DangerZone';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.account') };
}

/**
 * Account and data: export, deactivate, delete.
 *
 * <h2>The pending-deletion banner is rendered from the request list, not from account state</h2>
 * Signing in does not cancel a scheduled deletion, so an account can be perfectly usable and still be on
 * its way out. `GET /users/me/data-requests` is the only surface that reports it, which is why this page
 * reads it first and puts the cancel affordance at the top rather than in the danger zone at the bottom.
 */
export default async function AccountSettingsPage() {
  const t = await getT();
  let requests: DataRequestView[] | null = null;
  let error: string | null = null;

  try {
    const result = await api<DataRequestView[]>('/api/v1/users/me/data-requests');
    if (Array.isArray(result)) {
      requests = result;
    } else {
      error = t('accountData.loadError');
    }
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('accountData.loadError');
  }

  const pendingDeletion = requests?.find(
    (request) => request.type === 'DELETION' && request.cancellable,
  );
  const exports = requests?.filter((request) => request.type === 'EXPORT') ?? null;

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.account')}</h1>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error}</p>
          <Link href="/settings/account" className="nx-btn-secondary mt-16">
            {t('common.retry')}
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
            {t('accountData.pendingTitle')}
          </h2>
          <p className="mt-8 text-sm text-text">
            {pendingDeletion.effectiveAt ? (
              <>
                {t('accountData.pendingBefore')}{' '}
                <time
                  dateTime={pendingDeletion.effectiveAt}
                  title={absoluteTime(pendingDeletion.effectiveAt)}
                  className="font-semibold"
                >
                  {absoluteTime(pendingDeletion.effectiveAt)}
                </time>
                {t('accountData.pendingAfter')}
              </>
            ) : (
              t('accountData.pendingNoDate')
            )}
          </p>
          <p className="mt-8 text-xs text-text-muted">{t('accountData.pendingSignIn')}</p>
          <DangerZone mode="cancel-deletion" />
        </section>
      ) : null}

      <ExportPanel requests={exports} />

      <section aria-labelledby="danger" className="space-y-8">
        <h2 id="danger" className="text-base font-semibold">
          {t('accountData.dangerTitle')}
        </h2>

        <div className="nx-card p-16">
          <h3 className="text-sm font-semibold text-text">{t('accountData.deactivateTitle')}</h3>
          <p className="mt-4 text-xs text-text-muted">{t('accountData.deactivateBody')}</p>
          <DangerZone mode="deactivate" />
        </div>

        {!pendingDeletion ? (
          <div className="nx-card border-danger p-16">
            <h3 className="text-sm font-semibold text-danger">{t('accountData.deleteTitle')}</h3>
            <p className="mt-4 text-xs text-text-muted">{t('accountData.deleteBody')}</p>
            <p className="mt-4 text-xs text-text-subtle">{t('accountData.deleteExportFirst')}</p>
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
          {t('accountData.notesTitle')}
        </h2>
        <ul className="nx-card divide-y divide-border text-xs text-text-muted">
          <li className="p-12">
            {t('accountData.notesEmailBefore')}{' '}
            <Link href="/settings/security" className="text-accent-text hover:underline">
              {t('settings.security')}
            </Link>
            {t('accountData.notesEmailAfter')}
          </li>
          <li className="p-12">{t('accountData.notesBackups')}</li>
        </ul>
      </section>

      {requests && requests.length > 0 ? (
        <section aria-labelledby="history" className="space-y-8">
          <h2 id="history" className="text-base font-semibold">
            {t('accountData.historyTitle')}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {requests.map((request) => (
              <li key={request.requestId} className="flex items-center justify-between gap-8 p-12">
                <span className="min-w-0">
                  <span className="block text-sm text-text">
                    {request.type === 'EXPORT'
                      ? t('accountData.typeExport')
                      : t('accountData.typeDeletion')}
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
