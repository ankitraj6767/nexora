import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { OnboardingAdvance } from '../OnboardingAdvance';
import { ownProfileDraft } from '../profile-draft';
import { OnboardingProfileForm } from '../OnboardingProfileForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.profileMetaTitle') };
}

export default async function OnboardingProfile() {
  const t = await getT();
  // A failed or malformed own-profile read must not become a blank editable profile.
  const profile = ownProfileDraft(
    await api<ProfileView>('/api/v1/users/me', { expectedStatus: 200 }).catch(() => null),
  );

  return (
    <OnboardingShell
      step="profile"
      skip={false}
      title={t('onboarding.profileTitle')}
      description={t('onboarding.profileLead')}
    >
      {profile ? (
        <OnboardingProfileForm initial={profile} />
      ) : (
        <div role="alert" className="nx-card space-y-8 p-24">
          <p>{t('common.genericError')}</p>
          <div className="flex flex-wrap gap-8">
            <Link href="/onboarding/profile" className="nx-btn-secondary">
              {t('common.retry')}
            </Link>
            <OnboardingAdvance
              step="profile"
              skipped
              label={t('common.skip')}
              className="nx-btn-ghost px-12"
            />
          </div>
        </div>
      )}
    </OnboardingShell>
  );
}
