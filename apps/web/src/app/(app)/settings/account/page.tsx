import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import type { Translator } from '@/i18n/translate';
import { api, ApiError } from '@/lib/api';
import { absoluteTime, relativeTime } from '@/lib/format';
import { ExportPanel } from './ExportPanel';
import { DangerZone, LifecycleScopeProvider } from './DangerZone';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../security/passkey-session';
import { loadDeletionStatus, type DeletionStatus } from './deletion-status';
import { type HistoryRequest, parseRequestHistory, requestTypeLabels } from './request-history';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.account') };
}

/**
 * Account and data: export, deactivate, delete.
 *
 * The exact own-status read governs action presentation; capped history is informational only.
 * Native mutation-time authorization and deletion-worker locking remain authoritative.
 */
export default async function AccountSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ deletionStatus?: string | string[] }>;
}) {
  const t = await getT();
  if ((await searchParams).deletionStatus === 'check') {
    const status = await loadDeletionStatus();
    return (
      <div className="space-y-24">
        <h1 className="text-xl">{t('accountData.checkDeletionStatus')}</h1>
        <DeletionStatusPanel currentDeletion={status} t={t} readOnly />
        <a href="/settings/account" className="nx-btn-secondary">
          {t('accountData.returnToAccount')}
        </a>
      </div>
    );
  }
  const deletion = loadDeletionStatus();
  const viewerPromise = getViewer().catch(() => null);
  let requests: HistoryRequest[] | null = null;
  let error: string | null = null;

  try {
    requests = parseRequestHistory(await api<unknown>('/api/v1/users/me/data-requests'));
    if (requests === null) error = t('accountData.loadError');
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('accountData.loadError');
  }

  const [currentDeletion, viewer] = await Promise.all([deletion, viewerPromise]);
  const userId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  const scope = userId && binding ? { userId, binding } : null;
  const canShowCancellation =
    currentDeletion.kind === 'open' && currentDeletion.phase !== 'IN_PROGRESS';
  const canChange = currentDeletion.kind === 'none';
  const exports = requests?.filter((request) => request.type === 'EXPORT') ?? null;

  return (
    <LifecycleScopeProvider
      key={
        (binding ?? 'unavailable') +
        ':' +
        (currentDeletion.kind === 'open'
          ? currentDeletion.marker + ':' + currentDeletion.phase
          : currentDeletion.kind)
      }
    >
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

        <DeletionStatusPanel currentDeletion={currentDeletion} t={t} />

        {scope && canShowCancellation && currentDeletion.kind === 'open' ? (
          <section aria-label={t('accountData.keepAccount')} className="nx-card p-16">
            <DangerZone
              mode="cancel-deletion"
              userId={scope.userId}
              binding={scope.binding}
              marker={currentDeletion.marker}
            />
          </section>
        ) : null}

        <ExportPanel
          key={binding ?? 'unavailable'}
          scope={scope}
          requests={scope ? exports : null}
        />

        <section aria-labelledby="danger" className="space-y-8">
          <h2 id="danger" className="text-base font-semibold">
            {t('accountData.dangerTitle')}
          </h2>

          {scope && canChange ? (
            <>
              <div className="nx-card p-16">
                <h3 className="text-sm font-semibold text-text">
                  {t('accountData.deactivateTitle')}
                </h3>
                <p className="mt-4 text-xs text-text-muted">{t('accountData.deactivateBody')}</p>
                <DangerZone mode="deactivate" userId={scope.userId} binding={scope.binding} />
              </div>

              <div className="nx-card border-danger p-16">
                <h3 className="text-sm font-semibold text-danger">
                  {t('accountData.deleteTitle')}
                </h3>
                <p className="mt-4 text-xs text-text-muted">{t('accountData.deleteBody')}</p>
                <p className="mt-4 text-xs text-text-subtle">
                  {t('accountData.deleteExportFirst')}
                </p>
                <DangerZone mode="delete" userId={scope.userId} binding={scope.binding} />
              </div>
            </>
          ) : currentDeletion.kind === 'unavailable' || !scope ? (
            <p role="alert" className="nx-card p-16 text-sm text-text-muted">
              {t('accountData.deletionStatusUnavailable')}
            </p>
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
                <li
                  key={request.requestId}
                  className="flex items-center justify-between gap-8 p-12"
                >
                  <span className="min-w-0">
                    <span className="block text-sm text-text">
                      {t(requestTypeLabels[request.type])}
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
    </LifecycleScopeProvider>
  );
}

function DeletionStatusPanel({
  currentDeletion,
  t,
  readOnly = false,
}: {
  currentDeletion: DeletionStatus;
  t: Translator;
  readOnly?: boolean;
}) {
  return (
    <section aria-labelledby="deletion-status" className="nx-card p-16">
      <h2 id="deletion-status" className="text-base font-semibold text-text">
        {t('accountData.deletionStatusTitle')}
      </h2>
      {currentDeletion.kind === 'open' ? (
        <p className="mt-8 text-sm text-text">
          {currentDeletion.phase === 'IN_PROGRESS'
            ? t('accountData.deletionStatusStarted')
            : currentDeletion.phase === 'RECEIVED'
              ? t('accountData.deletionStatusReceived')
              : t('accountData.pendingTitle')}
          {currentDeletion.effectiveAt ? (
            <>
              {' '}
              {t('accountData.deletionStatusDate')}{' '}
              <time dateTime={currentDeletion.effectiveAt}>
                {absoluteTime(currentDeletion.effectiveAt)}
              </time>
            </>
          ) : null}
        </p>
      ) : currentDeletion.kind === 'none' ? (
        <p className="mt-8 text-sm text-text">{t('accountData.deletionStatusNone')}</p>
      ) : (
        <>
          <p className="mt-8 text-sm text-text">{t('accountData.deletionStatusUnavailable')}</p>
          {readOnly ? (
            <a href="/settings/account?deletionStatus=check" className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </a>
          ) : (
            <form action="/settings/account" method="get">
              <button type="submit" className="nx-btn-secondary mt-16">
                {t('common.retry')}
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
