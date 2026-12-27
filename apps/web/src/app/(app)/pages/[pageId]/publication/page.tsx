import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { NOINDEX } from '@/lib/seo';
import { getViewer } from '@/lib/viewer';
import { pageSettingsId } from '@/lib/page-settings-receipt';
import { publicationScope } from '@/lib/page-publication-receipt';
import { ManageHeader, ManageRefused, loadManagedPage } from '../manage';
import { PublicationPanel } from './PublicationPanel';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('pages.publication.title'), robots: NOINDEX };
}
export default async function PagePublicationPage({
  params,
}: {
  params: Promise<{ pageId: string }>;
}) {
  const { pageId } = await params;
  const [page, t, viewer] = await Promise.all([
    loadManagedPage(pageId),
    getT(),
    getViewer().catch(() => null),
  ]);
  const actor = viewer?.kind === 'signed-in' ? viewer.me.userId : null,
    scope = publicationScope(page, pageId, actor);
  if (
    !scope &&
    pageSettingsId(actor) &&
    page.id === pageId &&
    pageSettingsId(page.ownerUserId) &&
    (page.viewerRole == null || page.viewerRole === 'EDITOR' || page.viewerRole === 'ANALYST')
  )
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.publication.title')} />
        <ManageRefused page={page} adminOnly />
      </div>
    );
  return scope ? (
    <PublicationPanel
      key={JSON.stringify(scope)}
      scope={scope}
      header={
        <ManageHeader
          page={page}
          title={t('pages.publication.title')}
          lead={t('pages.publication.lead')}
        />
      }
    />
  ) : (
    <section role="alert" className="nx-card p-16 space-y-8">
      <p>{t('pages.publication.loadError')}</p>
      <a href={`/pages/${pageId}/publication`} className="nx-btn-secondary">
        {t('common.retry')}
      </a>
    </section>
  );
}
