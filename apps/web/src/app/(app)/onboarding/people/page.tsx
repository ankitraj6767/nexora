import Link from 'next/link';
import { OnboardingAdvance } from '../OnboardingAdvance';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { RecommendationView } from '@/lib/types';
import { hydratePeople } from '@/lib/people';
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
  const picks =
    (await api<RecommendationView[]>('/api/v1/recommendations/people?limit=8').catch(() => null)) ??
    [];
  const summaries = await hydratePeople(picks.map((pick) => pick.candidateId));

  const renderable = picks.filter((pick) => summaries.has(pick.candidateId));

  return (
    <OnboardingShell
      step="people"
      skip={false}
      title={t('onboarding.peopleTitle')}
      description={t('onboarding.peopleLead')}
    >
      {renderable.length > 0 ? (
        <ul className="nx-card divide-y divide-border">
          {renderable.map((pick) => {
            const person = summaries.get(pick.candidateId);
            if (!person) return null;
            return (
              <li key={pick.candidateId}>
                <PersonSuggestion recommendation={pick} person={person} domain="PEOPLE" />
              </li>
            );
          })}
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
          step="people"
          skipped
          label={t('common.skip')}
          className="nx-btn-ghost px-12"
        />
        <OnboardingAdvance step="people" label={t('common.continue')} className="nx-btn-primary" />
      </div>
    </OnboardingShell>
  );
}
