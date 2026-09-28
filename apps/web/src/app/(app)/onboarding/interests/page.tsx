import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { InterestTopic, MyInterests } from '@/lib/types';
import { getT } from '@/i18n/server';
import { OnboardingShell, nextStep } from '../OnboardingShell';
import { InterestsStep } from './InterestsStep';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('interests.title') };
}

/**
 * The interests step: `GET /interests` for the vocabulary and `GET /users/me/interests` for what is already
 * chosen (a reader who comes back to this step sees their own picks, not a blank slate). Saving is
 * `PUT /users/me/interests`; skipping, via the shell, saves nothing.
 *
 * Each read fails independently: without the vocabulary there is nothing to pick from, so that is an error with a
 * retry; without the caller's own list the picker starts empty and a save still replaces the set correctly.
 */
export default async function OnboardingInterests() {
  const t = await getT();
  const [topics, mine] = await Promise.all([
    api<InterestTopic[]>('/api/v1/interests', { cache: 'force-cache' }).catch(() => null),
    api<MyInterests>('/api/v1/users/me/interests').catch(() => null),
  ]);

  return (
    <OnboardingShell
      step="interests"
      title={t('interests.title')}
      description={t('interests.lead')}
    >
      {topics === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('interests.loadError')}</p>
          <Link href="/onboarding/interests" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : topics.length === 0 ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('interests.empty')}</p>
          <Link href={nextStep('interests')} className="nx-btn-primary mt-16">
            {t('common.continue')}
          </Link>
        </div>
      ) : (
        <InterestsStep
          topics={topics}
          chosen={mine?.interests.map((row) => row.key) ?? []}
          max={mine?.maxInterests ?? 30}
          next={nextStep('interests')}
        />
      )}
    </OnboardingShell>
  );
}
