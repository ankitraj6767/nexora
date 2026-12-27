import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { NOINDEX } from '@/lib/seo';
import { ManageHeader, ManageRefused, isPageAdmin, loadManagedPage } from '../manage';
import { EditPageForm } from './EditPageForm';
import { getViewer } from '@/lib/viewer';
import { pageSettingsId, pageSettingsValues } from '@/lib/page-settings-receipt';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('pages.edit.title'), robots: NOINDEX };
}

/**
 * A page's settings: name, category, description, contact details and the call-to-action button.
 *
 * Admin only (`PATCH /pages/{id}` is `PAGES_PAGE_UPDATE_ADMIN` and the page role must be ADMIN). Anybody else is
 * told so rather than shown a form whose save would 403.
 */
export default async function EditPagePage({ params }: { params: Promise<{ pageId: string }> }) {
  const { pageId } = await params;
  const [page, t, viewer] = await Promise.all([
    loadManagedPage(pageId),
    getT(),
    getViewer().catch(() => null),
  ]);
  const viewerId =
    viewer?.kind === 'signed-in' && pageSettingsId(viewer.me.userId) ? viewer.me.userId : undefined;
  const initialValues = pageSettingsValues(page, pageId);
  return (
    <div className="space-y-16">
      <ManageHeader page={page} title={t('pages.edit.title')} lead={t('pages.edit.lead')} />
      {isPageAdmin(page.viewerRole) && viewerId && initialValues ? (
        <EditPageForm
          key={JSON.stringify([page.id, viewerId])}
          page={page}
          viewerId={viewerId}
          initialValues={initialValues}
        />
      ) : (
        <ManageRefused page={page} adminOnly />
      )}
    </div>
  );
}
