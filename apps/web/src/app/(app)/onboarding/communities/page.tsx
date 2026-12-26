import Link from 'next/link';
import { OnboardingAdvance } from '../OnboardingAdvance';
import type { Metadata } from 'next';
import { ownListScope } from '../../settings/own-list-scope';
import { readCommunitiesTray } from '../recommendation-trays';
import { getT } from '@/i18n/server';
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
  const [t, owner] = await Promise.all([getT(), ownListScope()]);
  const tray = owner ? await readCommunitiesTray(owner) : { state: 'error' as const };

  return (
    <OnboardingShell
      step="communities"
      title={t('onboarding.communitiesTitle')}
      description={t('onboarding.communitiesLead')}
    >
      {tray.state === 'error' ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.communitiesError')}</p>
          <Link href="/onboarding/communities" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : tray.state !== 'rows' || !owner ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('onboarding.communitiesEmpty')}</p>
          <Link href="/communities" className="nx-btn-secondary mt-16">
            {t('nav.communities')}
          </Link>
        </div>
      ) : (
        <>
          {tray.partial ? (
            <div role="alert" className="nx-card p-12 text-sm text-text">
              <p>{t('onboarding.suggestionsPartial')}</p>
              <Link href="/onboarding/communities" className="nx-btn-secondary mt-8">
                {t('common.retry')}
              </Link>
            </div>
          ) : null}
          <ul className="nx-card divide-y divide-border">
            {tray.rows.map(({ pick, community }) => (
              <li key={community.id}>
                <CommunitySuggestion
                  key={owner.userId + ':' + owner.binding + ':' + community.id}
                  owner={owner}
                  reviewHref="/onboarding/communities"
                  recommendation={pick}
                  community={community}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="flex justify-end">
        <OnboardingAdvance
          owner={owner}
          step="communities"
          label={t('common.continue')}
          className="nx-btn-primary"
        />
      </div>
    </OnboardingShell>
  );
}
