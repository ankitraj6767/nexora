import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileViewWithLinks } from '@/lib/types';
import { getMetaConfig } from '@/lib/meta';
import { formatBirthday } from '@/lib/profile-links';
import { getFormatLocale, getT } from '@/i18n/server';
import { ProfileForm } from './ProfileForm';
import { HandleEditor } from './HandleEditor';
import { ProfileImages } from './ProfileImages';
import { currentPasskeyBinding } from '../security/passkey-session';
import { readPrivacyCatalogue } from '../privacy/privacy-catalogue';
import { readProfileLinks } from './profile-receipts';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.profilePage.title') };
}

/**
 * Edit your own profile.
 *
 * Reads through `/users/me`, which is never gated — an account can always see itself — so every field
 * arrives at its true value rather than the projection a stranger would get. That distinction matters
 * here: reading through the public endpoint would show a withheld field as empty, and saving the form
 * would then erase it.
 */
export default async function EditProfilePage() {
  const [me, t, meta, privacy, formatLocale] = await Promise.all([
    api<ProfileViewWithLinks>('/api/v1/users/me', {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        if (headers.has('content-range')) throw Error('Incomplete own profile');
      },
    }),
    getT(),
    getMetaConfig(),
    // Only for the birthday control. A failure leaves the rest of the form usable and says where to change it.
    api<unknown>('/api/v1/privacy/settings', {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 262144,
      onHeaders: (headers) => {
        if (headers.has('content-range')) throw Error('Incomplete privacy catalogue');
      },
    })
      .then(readPrivacyCatalogue)
      .catch(() => null),
    getFormatLocale(),
  ]);
  const birthdayVisibility = privacy?.settings.find(
    (setting) => setting.key === 'privacy.profile.birthday_visibility',
  )?.value;
  // A server that predates links still sends the website; it becomes the first row.
  const links =
    me?.links !== undefined
      ? readProfileLinks(me.links)
      : typeof me?.websiteUrl === 'string' && me.websiteUrl
        ? [{ url: me.websiteUrl }]
        : [];
  const binding = typeof me?.userId === 'string' ? await currentPasskeyBinding(me.userId) : null;
  if (
    me?.isSelf !== true ||
    !me.userId ||
    !binding ||
    typeof me.handle !== 'string' ||
    !me.handle ||
    typeof me.displayName !== 'string' ||
    !links ||
    (['bio', 'pronouns', 'locationText', 'workplace', 'education', 'websiteUrl'] as const).some(
      (key) => me[key] != null && typeof me[key] !== 'string',
    ) ||
    (me.showBirthYear != null && typeof me.showBirthYear !== 'boolean')
  )
    return (
      <div role="alert" className="nx-card p-24">
        <p>{t('common.genericError')}</p>
        <Link href="/settings/profile" className="nx-btn-secondary mt-8">
          {t('common.retry')}
        </Link>
      </div>
    );

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.profilePage.title')}</h1>
      </div>

      <ProfileImages
        key={'images:' + binding}
        avatar={me.avatar}
        expectedUserId={me.userId}
        binding={binding}
        avatarMediaId={me.avatarMediaId ?? null}
        coverMediaId={me.coverMediaId ?? null}
        cover={me.cover}
        displayName={me.displayName ?? me.handle ?? ''}
      />

      {me.handle && me.userId && (
        <HandleEditor key={'handle:' + binding} userId={me.userId} currentHandle={me.handle} />
      )}

      <ProfileForm
        key={'profile:' + binding}
        userId={me.userId}
        binding={binding}
        handle={me.handle ?? ''}
        displayName={me.displayName ?? ''}
        {...(meta?.displayNameMaxChars ? { displayNameMax: meta.displayNameMaxChars } : {})}
        bio={me.bio ?? ''}
        pronouns={me.pronouns ?? ''}
        locationText={me.locationText ?? ''}
        links={links}
        workplace={me.workplace ?? ''}
        education={me.education ?? ''}
        {...(me.birthday ? { birthdayText: formatBirthday(me.birthday, formatLocale) } : {})}
        {...(birthdayVisibility ? { birthdayVisibility } : {})}
        minor={privacy?.minor ?? false}
        showBirthYear={me.showBirthYear ?? false}
      />

      <section aria-labelledby="profile-interests" className="nx-card p-16">
        <h2 id="profile-interests" className="text-base font-semibold text-text">
          {t('settings.interests')}
        </h2>
        <p className="mt-4 text-sm text-text-muted">{t('settings.interestsDesc')}</p>
        <Link href="/settings/interests" className="nx-btn-secondary mt-12">
          {t('interests.edit')}
        </Link>
      </section>
    </div>
  );
}
