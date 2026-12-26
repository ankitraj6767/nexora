import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { CreateCommunityForm } from './CreateCommunityForm';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('communities.new.title') };
}

export default async function NewCommunityPage() {
  const [t, viewer] = await Promise.all([
    getT(),
    api<ProfileView>('/api/v1/users/me', { expectedStatus: 200, rejectRedirect: true }).catch(
      () => null,
    ),
  ]);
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

      {viewer?.userId ? (
        <CreateCommunityForm key={viewer.userId} expectedViewerId={viewer.userId} />
      ) : (
        <div role="alert" className="nx-card p-16 space-y-8">
          <p>{t('communities.new.error')}</p>
          <a href="/communities" className="nx-btn-secondary">
            {t('communities.new.back')}
          </a>
        </div>
      )}
    </section>
  );
}
