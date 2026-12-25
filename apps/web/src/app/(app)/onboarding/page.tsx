import { OnboardingAdvance } from './OnboardingAdvance';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { getT } from '@/i18n/server';
import { OnboardingShell } from './OnboardingShell';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.welcome') };
}

export default async function OnboardingWelcome() {
  const t = await getT();
  return (
    <OnboardingShell
      step="welcome"
      skip={false}
      title={t('onboarding.welcomeTitle', { brand: brand.name })}
      description={t('onboarding.welcomeLead')}
    >
      <div className="nx-card space-y-16 p-24">
        <ul className="space-y-8 text-sm text-text">
          <li>{t('onboarding.welcomeBio')}</li>
          <li>{t('onboarding.welcomePhoto')}</li>
          <li>{t('onboarding.welcomePrivacy')}</li>
          <li>{t('onboarding.welcomeOptional')}</li>
        </ul>
        <div className="flex items-center gap-8">
          <OnboardingAdvance
            step="welcome"
            label={t('onboarding.getStarted')}
            className="nx-btn-primary"
          />
          <OnboardingAdvance
            step="welcome"
            skipped
            leave
            label={t('common.skipForNow')}
            className="nx-btn-ghost px-12"
          />
        </div>
      </div>
    </OnboardingShell>
  );
}
