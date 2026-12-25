import Link from 'next/link';
import { OnboardingAdvance } from '../OnboardingAdvance';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { CommunityView, RecommendationView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { OnboardingShell } from '../OnboardingShell';
import { CommunitySuggestion } from '../../discover/CommunitySuggestion';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.communitiesTitle') };
}

/**
 * The communities step: suggested communities from `GET /recommendations/communities`, each resolved through
 * `GET /communities/{id}` (which re-applies the community's own gate; there is no batch endpoint), rendered with
 * Discover's `CommunitySuggestion` so joining, requesting and dismissing behave identically in both places.
 *
 * Empty is expected for a brand-new account — the recommender works from the viewer's graph — so the empty state
 * points at the full directory instead of reading as a fault.
 */
export default async function OnboardingCommunities() {
  const [t, viewer] = await Promise.all([getT(), getViewer()]);
  const viewerId = viewer.kind === 'signed-in' ? viewer.me.userId : undefined;
  const picks = await api<RecommendationView[]>(
    '/api/v1/recommendations/communities?limit=6',
  ).catch(() => null);
  const resolved = await Promise.all(
    (picks ?? []).map(async (pick) => ({
      pick,
      community: await api<CommunityView>(`/api/v1/communities/${pick.candidateId}`).catch(
        () => null,
      ),
    })),
  );
  const rows = resolved.filter(
    (row): row is { pick: RecommendationView; community: CommunityView } => row.community !== null,
  );

  return (
    <OnboardingShell
      step="communities"
      title={t('onboarding.communitiesTitle')}
      description={t('onboarding.communitiesLead')}
    >
      {picks === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.communitiesError')}</p>
          <Link href="/onboarding/communities" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : rows.length === 0 ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.communitiesEmpty')}</p>
          <Link href="/communities" className="nx-btn-secondary mt-16">
            {t('nav.communities')}
          </Link>
        </div>
      ) : (
        <ul className="nx-card divide-y divide-border">
          {rows.map(({ pick, community }) => (
            <li key={community.id}>
              <CommunitySuggestion
                key={(viewerId ?? 'unavailable') + ':' + community.id}
                viewerId={viewerId}
                recommendation={pick}
                community={community}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end">
        <OnboardingAdvance
          step="communities"
          label={t('common.continue')}
          className="nx-btn-primary"
        />
      </div>
    </OnboardingShell>
  );
}
