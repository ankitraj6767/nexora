import Link from 'next/link';
import { OnboardingAdvance } from '../OnboardingAdvance';
import type { Metadata } from 'next';
import { ownListScope } from '../../settings/own-list-scope';
import { readPeopleTray } from '../recommendation-trays';
import { ONBOARDING_PEOPLE_ORIGIN, searchPath } from '@/lib/search-origin';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { PersonSuggestion } from '../../discover/PersonSuggestion';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.peopleMetaTitle') };
}

/**
 * The people step: suggested accounts to follow, reusing the same recommender and row component as
 * Discover.
 *
 * A brand-new account often has nothing to suggest — the recommender works from the viewer's own graph
 * — so the empty state is honest about that rather than reading as a fault, and the step is skippable
 * either way.
 */
export default async function OnboardingPeople() {
  const t = await getT();
  const owner = await ownListScope();
  const tray = owner ? await readPeopleTray(owner) : { state: 'error' as const };

  return (
    <OnboardingShell
      step="people"
      skip={false}
      title={t('onboarding.peopleTitle')}
      description={t('onboarding.peopleLead')}
    >
      {tray.state === 'error' ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.communitiesError')}</p>
          <Link href="/onboarding/people" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : tray.state === 'rows' && owner ? (
        <ul className="nx-card divide-y divide-border">
          {tray.rows.map(({ pick, person }) => (
            <li key={pick.candidateId}>
              <PersonSuggestion
                key={owner.userId + ':' + owner.binding + ':' + pick.candidateId}
                owner={owner}
                reviewHref="/onboarding/people"
                recommendation={pick}
                person={person}
                domain="PEOPLE"
              />
            </li>
          ))}
        </ul>
      ) : (
        <div className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.peopleEmpty')}</p>
          <p className="mx-auto mt-4 max-w-prose text-xs text-text-muted">
            {t('onboarding.peopleEmptyBody')}
          </p>
        </div>
      )}

      <Link
        href={searchPath(new URLSearchParams({ tab: 'people' }), ONBOARDING_PEOPLE_ORIGIN)}
        className="nx-btn-secondary"
      >
        {t('messages.peopleSearchLabel')}
      </Link>

      <div className="mt-16 flex items-center justify-between gap-8">
        <OnboardingAdvance
          owner={owner}
          step="people"
          skipped
          label={t('common.skip')}
          className="nx-btn-ghost px-12"
        />
        <OnboardingAdvance
          owner={owner}
          step="people"
          label={t('common.continue')}
          className="nx-btn-primary"
        />
      </div>
    </OnboardingShell>
  );
}
