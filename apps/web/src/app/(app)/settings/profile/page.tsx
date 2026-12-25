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

/** The part of `GET /privacy/settings` this page reads. */
interface PrivacySettingsResponse {
  settings: { key: string; value: string }[];
  minor: boolean;
}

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
    api<ProfileViewWithLinks>('/api/v1/users/me'),
    getT(),
    getMetaConfig(),
    // Only for the birthday control. A failure leaves the rest of the form usable and says where to change it.
    api<PrivacySettingsResponse>('/api/v1/privacy/settings').catch(() => null),
    getFormatLocale(),
  ]);
  const birthdayVisibility = privacy?.settings.find(
    (setting) => setting.key === 'privacy.profile.birthday_visibility',
  )?.value;
  // A server that predates links still sends the website; it becomes the first row.
  const links = me.links ?? (me.websiteUrl ? [{ url: me.websiteUrl }] : []);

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
        avatar={me.avatar}
        expectedUserId={me.userId}
        cover={me.cover}
        displayName={me.displayName ?? me.handle ?? ''}
      />

      {me.handle && me.userId && (
        <HandleEditor key={me.userId} userId={me.userId} currentHandle={me.handle} />
      )}

      <ProfileForm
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
