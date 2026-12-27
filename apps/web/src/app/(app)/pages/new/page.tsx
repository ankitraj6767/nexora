import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { CreatePageForm } from './CreatePageForm';
import { getViewer } from '@/lib/viewer';
import { pageCreateId } from '@/lib/page-create-receipt';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('pages.createTitle') };
}
export default async function NewPagePage() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const viewerId =
    viewer?.kind === 'signed-in' && pageCreateId(viewer.me.userId) ? viewer.me.userId : undefined;
  return (
    <div className="space-y-16">
      <header className="flex items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">{t('pages.createTitle')}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('pages.createLead')}</p>
        </div>
        <Link href="/pages" className="nx-btn-ghost px-12">
          {t('common.cancel')}
        </Link>
      </header>
      {viewerId ? (
        <CreatePageForm key={viewerId} viewerId={viewerId} />
      ) : (
        <p role="alert" className="nx-card p-16 text-sm">
          {t('pages.managed.unavailable')}
        </p>
      )}
    </div>
  );
}
