import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { OnboardingProfileForm } from '../OnboardingProfileForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.profileMetaTitle') };
}

export default async function OnboardingProfile() {
  const t = await getT();
  // The handle is only used so the profile write can revalidate the profile page. A failed read here
  // should not block onboarding, so it degrades to no handle rather than throwing.
  let handle: string | undefined;
  try {
    const me = await api<ProfileView>('/api/v1/users/me');
    handle = me.handle;
  } catch {
    handle = undefined;
  }

  return (
    <OnboardingShell
      step="profile"
      skip={false}
      title={t('onboarding.profileTitle')}
      description={t('onboarding.profileLead')}
    >
      <OnboardingProfileForm handle={handle} />
    </OnboardingShell>
  );
}
