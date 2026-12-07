import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { OnboardingShell, nextStep } from '../OnboardingShell';
import { ProfileImageSlot } from '../../settings/profile/ProfileImages';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.photoTitle') };
}

/**
 * The photo step: an avatar, through exactly the upload path settings uses (`ProfileImageSlot` — direct to
 * storage, then `PATCH /users/me/profile { avatarMediaId }` once the upload completes). One write path, not an
 * onboarding copy that could drift.
 *
 * A failed read of the current profile is not a failed step: the slot works without it, it just cannot show
 * a photo that is already there.
 */
export default async function OnboardingPhoto() {
  const t = await getT();
  const me = await api<ProfileView>('/api/v1/users/me').catch(() => null);
  return (
    <OnboardingShell
      step="photo"
      title={t('onboarding.photoTitle')}
      description={t('onboarding.photoLead')}
    >
      <div className="nx-card space-y-16 p-16">
        <ProfileImageSlot
          slot="avatar"
          current={me?.avatar}
          expectedUserId={me?.userId}
          displayName={me?.displayName ?? me?.handle ?? '?'}
        />
        <div className="flex justify-end border-t border-border pt-12">
          <Link href={nextStep('photo')} className="nx-btn-primary">
            {t('common.continue')}
          </Link>
        </div>
      </div>
    </OnboardingShell>
  );
}
