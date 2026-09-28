import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { CreateCommunityForm } from './CreateCommunityForm';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('communities.new.title') };
}

export default async function NewCommunityPage() {
  const t = await getT();
  return (
    <section aria-labelledby="new-community-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link
          href="/communities"
          aria-label={t('communities.new.back')}
          className="nx-btn-ghost px-8"
        >
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="new-community-heading" className="text-xl font-bold text-text">
          {t('communities.new.title')}
        </h1>
      </div>

      <CreateCommunityForm />
    </section>
  );
}
