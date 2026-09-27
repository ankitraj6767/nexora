import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { RecommendationView } from '@/lib/types';
import { hydratePeople } from '@/lib/people';
import { OnboardingShell } from '../OnboardingShell';
import { PersonSuggestion } from '../../discover/PersonSuggestion';

export const metadata: Metadata = { title: 'Find people to follow' };

/**
 * The people step: suggested accounts to follow, reusing the same recommender and row component as
 * Discover.
 *
 * A brand-new account often has nothing to suggest — the recommender works from the viewer's own graph
 * — so the empty state is honest about that rather than reading as a fault, and the step is skippable
 * either way.
 */
export default async function OnboardingPeople() {
  const picks =
    (await api<RecommendationView[]>('/api/v1/recommendations/people?limit=8').catch(() => null)) ??
    [];
  const summaries = await hydratePeople(picks.map((pick) => pick.candidateId));

  const renderable = picks.filter((pick) => summaries.has(pick.candidateId));

  return (
    <OnboardingShell
      step="people"
      skip={false}
      title="Follow a few people"
      description="Following accounts is what fills your home feed."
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
          <p className="text-sm text-text">No suggestions yet.</p>
          <p className="mx-auto mt-4 max-w-prose text-xs text-text-muted">
            Suggestions are built from who you already know. Use Search to find people, and this
            fills up as you connect.
          </p>
          <Link href="/search" className="nx-btn-secondary mt-16">
            Search for people
          </Link>
        </div>
      )}

      <div className="mt-16 flex items-center justify-between gap-8">
        <Link href="/onboarding/communities" className="nx-btn-ghost px-12">
          Skip
        </Link>
        <Link href="/onboarding/communities" className="nx-btn-primary">
          Continue
        </Link>
      </div>
    </OnboardingShell>
  );
}
