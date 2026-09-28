import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { InterestTopic, MyInterests } from '@/lib/types';
import { getT } from '@/i18n/server';
import { InterestPicker } from '../../InterestPicker';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('interests.title') };
}

/**
 * The caller's interests, outside onboarding. Private to them — `GET /users/me/interests` is visible to nobody
 * else — and used as a feed signal, which the lead says in plain words.
 */
export default async function InterestsSettingsPage() {
  const t = await getT();
  let topics: InterestTopic[] | null = null;
  let mine: MyInterests | null = null;
  let error: string | null = null;
  try {
    [topics, mine] = await Promise.all([
      api<InterestTopic[]>('/api/v1/interests', { cache: 'force-cache' }),
      api<MyInterests>('/api/v1/users/me/interests'),
    ]);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('interests.loadError');
  }

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('interests.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('interests.settingsLead')}</p>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{error}</p>
          <Link href="/settings/interests" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : topics && topics.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">{t('interests.empty')}</p>
      ) : topics && mine ? (
        <InterestPicker
          topics={topics}
          chosen={mine.interests.map((row) => row.key)}
          max={mine.maxInterests}
        />
      ) : null}
    </div>
  );
}
