import { OnboardingAdvance } from '../OnboardingAdvance';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { OnboardingShell } from '../OnboardingShell';
import { ProfileImageSlot } from '../../settings/profile/ProfileImages';
import { currentPasskeyBinding } from '../../settings/security/passkey-session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('onboarding.photoTitle') };
}

/**
 * The photo step: an avatar, through exactly the upload path settings uses (`ProfileImageSlot` — direct to
 * storage, then `PATCH /users/me/profile { avatarMediaId }` once the upload completes). One write path, not an
 * onboarding copy that could drift.
 *
 * A failed own profile read leaves the optional upload closed; a fresh current owner is required before any
 * ticket or association can be created.
 */
export default async function OnboardingPhoto() {
  const t = await getT();
  const me = await api<ProfileView>('/api/v1/users/me', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders: (headers) => {
      const media = headers.get('content-type');
      if (
        headers.has('content-range') ||
        media === null ||
        media.includes(',') ||
        media.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
      )
        throw Error('Incomplete own profile');
    },
  }).catch(() => null);
  const binding =
    me?.isSelf === true && typeof me.userId === 'string'
      ? await currentPasskeyBinding(me.userId)
      : null;
  return (
    <OnboardingShell
      step="photo"
      title={t('onboarding.photoTitle')}
      description={t('onboarding.photoLead')}
    >
      <div className="nx-card space-y-16 p-16">
        {me?.userId && binding ? (
          <ProfileImageSlot
            key={me.userId + ':' + binding}
            slot="avatar"
            current={me.avatar}
            expectedMediaId={me.avatarMediaId ?? null}
            expectedUserId={me.userId}
            binding={binding}
            displayName={me.displayName ?? me.handle ?? '?'}
          />
        ) : (
          <div role="alert" className="space-y-8">
            <p>{t('settings.profilePage.saveUnconfirmed')}</p>
            <a href="/onboarding/photo" className="nx-btn-secondary">
              {t('settings.profilePage.reviewPhoto')}
            </a>
          </div>
        )}
        <div className="flex justify-end border-t border-border pt-12">
          <OnboardingAdvance step="photo" label={t('common.continue')} className="nx-btn-primary" />
        </div>
      </div>
    </OnboardingShell>
  );
}
