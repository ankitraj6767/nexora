import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { PrivacyPresetForm } from './PrivacyPresetForm';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../../settings/security/passkey-session';
import { readPrivacyCatalogue } from '../../settings/privacy/privacy-catalogue';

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
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const userId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  const settings =
    userId && binding
      ? await api<unknown>('/api/v1/privacy/settings', {
          expectedStatus: 200,
          noRetry: true,
          rejectRedirect: true,
          boundedJsonBytes: 262144,
          onHeaders: (headers) => {
            if (headers.has('content-range')) throw Error('Incomplete catalogue');
          },
        })
          .then(readPrivacyCatalogue)
          .catch(() => null)
      : null;

  return (
    <OnboardingShell
      step="privacy"
      skip={false}
      title={t('onboarding.privacyTitle')}
      description={t('onboarding.privacyLead')}
    >
      {!settings ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('privacySettings.loadError')}</p>
          <Link href="/onboarding/privacy" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}
      {userId && binding ? (
        <PrivacyPresetForm
          key={binding}
          userId={userId}
          binding={binding}
          current={
            settings
              ? Object.fromEntries(settings.settings.map((setting) => [setting.key, setting.value]))
              : null
          }
        />
      ) : null}
    </OnboardingShell>
  );
}
