import Link from 'next/link';
import type { Metadata } from 'next';
import { ownListScope } from '../../settings/own-list-scope';
import { readOwnedInterests } from '../../interests-actions';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { InterestsStep } from './InterestsStep';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('interests.title') };
}

/**
 * The interests step: `GET /interests` for the vocabulary and `GET /users/me/interests` for what is already
 * chosen (a reader who comes back to this step sees their own picks, not a blank slate). Saving is
 * `PUT /users/me/interests`; skipping, via the shell, saves nothing.
 *
 * Both reads must be complete and current for replacement. An unavailable selection is never an empty draft;
 * the explicit owner-bound skip keeps existing choices.
 */
export default async function OnboardingInterests() {
  const t = await getT();
  const owner = await ownListScope();
  const data = owner ? await readOwnedInterests(owner) : null;
  return (
    <OnboardingShell
      step="interests"
      title={t('interests.title')}
      description={t('interests.lead')}
      skip={false}
    >
      {owner ? (
        <InterestsStep key={owner.userId + ':' + owner.binding} owner={owner} data={data} />
      ) : (
        <div role="alert" className="nx-card p-24 text-center">
          <p>{t('interests.loadError')}</p>
          <Link href="/onboarding/interests" className="nx-btn-secondary">
            {t('common.retry')}
          </Link>
        </div>
      )}
    </OnboardingShell>
  );
}
