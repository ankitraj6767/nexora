import Link from 'next/link';
import type { Metadata } from 'next';
import { ownListScope } from '../own-list-scope';
import { readOwnedInterests } from '../../interests-actions';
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
  const owner = await ownListScope();
  const data = owner ? await readOwnedInterests(owner) : null;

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

      {!data || !owner ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('interests.loadError')}</p>
          <Link href="/settings/interests" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : data.topics.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">{t('interests.empty')}</p>
      ) : data && owner ? (
        <InterestPicker
          key={owner.userId + ':' + owner.binding}
          owner={owner}
          topics={data.topics}
          chosen={data.view.interests.map((row) => row.key)}
          max={data.view.maxInterests}
        />
      ) : null}
    </div>
  );
}
