import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { NOINDEX } from '@/lib/seo';
import { ManageHeader, ManageRefused, isPageAdmin, loadManagedPage } from '../manage';
import { EditPageForm } from './EditPageForm';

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
  const [page, t] = await Promise.all([loadManagedPage(pageId), getT()]);
  return (
    <div className="space-y-16">
      <ManageHeader page={page} title={t('pages.edit.title')} lead={t('pages.edit.lead')} />
      {isPageAdmin(page.viewerRole) ? (
        <EditPageForm page={page} />
      ) : (
        <ManageRefused page={page} adminOnly />
      )}
    </div>
  );
}
