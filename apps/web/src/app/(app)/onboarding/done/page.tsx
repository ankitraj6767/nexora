import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { TrackEvent } from '@/app/_analytics/TrackEvent';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.doneMetaTitle') };
}

export default async function OnboardingDone() {
  const t = await getT();
  return (
    <OnboardingShell
      step="done"
      skip={false}
      title={t('onboarding.doneTitle')}
      description={t('onboarding.doneLead')}
    >
      <TrackEvent name="onboarding_completed" properties={{}} onceKey="done" />
      <div className="nx-card space-y-16 p-24">
        <p className="text-sm text-text">{t('onboarding.doneBody', { brand: brand.name })}</p>
        <div className="flex flex-wrap items-center gap-8">
          <Link href="/feed" className="nx-btn-primary">
            {t('onboarding.goToFeed')}
          </Link>
          <Link href="/settings/privacy" className="nx-btn-secondary">
            {t('onboarding.reviewPrivacy')}
          </Link>
        </div>
      </div>
    </OnboardingShell>
  );
}
