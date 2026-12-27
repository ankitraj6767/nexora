import type { Metadata } from 'next';
import { getT, getFormatLocale } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { api, ApiError } from '@/lib/api';
import { NOINDEX } from '@/lib/seo';
import { pageSettingsId } from '@/lib/page-settings-receipt';
import {
  exactVerificationHistory,
  pageVerificationScope,
  type VerificationRow,
} from '@/lib/page-verification-receipt';
import { ManageHeader, ManageRefused, loadManagedPage } from '../manage';
import { VerificationPanel } from './VerificationPanel';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('pages.verification.title'), robots: NOINDEX };
}
export default async function PageVerificationPage({
  params,
}: {
  params: Promise<{ pageId: string }>;
}) {
  const { pageId } = await params;
  const [page, t, locale, viewer] = await Promise.all([
    loadManagedPage(pageId),
    getT(),
    getFormatLocale(),
    getViewer().catch(() => null),
  ]);
  const actor = viewer?.kind === 'signed-in' ? viewer.me.userId : null,
    scope = pageVerificationScope(page, pageId, actor);
  if (
    !scope &&
    pageSettingsId(actor) &&
    page.id === pageId &&
    pageSettingsId(page.ownerUserId) &&
    (page.viewerRole == null || page.viewerRole === 'EDITOR' || page.viewerRole === 'ANALYST')
  )
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.verification.title')} />
        <ManageRefused page={page} adminOnly />
      </div>
    );
  let history: VerificationRow[] | null = null,
    denied = false;
  if (scope) {
    try {
      history = exactVerificationHistory(
        await api<unknown>(`/api/v1/pages/${pageId}/verification`, {
          expectedStatus: 200,
          rejectRedirect: true,
          noRetry: true,
        }),
        pageId,
      );
    } catch (error) {
      denied = error instanceof ApiError && error.status === 403;
    }
  }
  if (denied)
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.verification.title')} />
        <ManageRefused page={page} adminOnly />
      </div>
    );
  return scope && history ? (
    <VerificationPanel
      key={JSON.stringify(scope)}
      scope={scope}
      history={history}
      locale={locale}
      header={
        <ManageHeader
          page={page}
          title={t('pages.verification.title')}
          lead={t('pages.verification.lead')}
        />
      }
    />
  ) : (
    <section role="alert" className="nx-card p-16 space-y-8">
      <p>{t('pages.verification.loadError')}</p>
      <a href={`/pages/${pageId}/verification`} className="nx-btn-secondary">
        {t('common.retry')}
      </a>
    </section>
  );
}
