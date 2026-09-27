import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { PrivacyPresetForm } from './PrivacyPresetForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.privacyTitle') };
}

/**
 * The privacy step: one choice among three starting points, applied through the same sparse
 * `PATCH /privacy/settings` the settings screen uses.
 *
 * The current values are read first so the preset can send only the keys it actually changes — every key sent
 * becomes explicit on the server and stops following future default changes (see `updatePrivacySettings`),
 * so sending a whole preset blindly would opt the account out of defaults it already agreed with.
 */
export default async function OnboardingPrivacy() {
  const t = await getT();
  const settings = await api<{ settings: { key: string; value: string }[] }>(
    '/api/v1/privacy/settings',
  ).catch(() => null);

  return (
    <OnboardingShell
      step="privacy"
      title={t('onboarding.privacyTitle')}
      description={t('onboarding.privacyLead')}
    >
      {settings ? (
        <PrivacyPresetForm
          current={Object.fromEntries(
            settings.settings.map((setting) => [setting.key, setting.value]),
          )}
        />
      ) : (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">We could not load your privacy settings.</p>
          <Link href="/onboarding/privacy" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      )}
    </OnboardingShell>
  );
}
