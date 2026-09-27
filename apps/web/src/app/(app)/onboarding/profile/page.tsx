import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { OnboardingShell } from '../OnboardingShell';
import { OnboardingProfileForm } from '../OnboardingProfileForm';

export const metadata: Metadata = { title: 'Set up your profile' };

export default async function OnboardingProfile() {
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
      title="Tell people about you"
      description="A bio helps people recognise you. All optional."
    >
      <OnboardingProfileForm handle={handle} />
    </OnboardingShell>
  );
}
