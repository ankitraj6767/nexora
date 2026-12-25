import type { Metadata } from 'next';
import { api } from '@/lib/api';
import { pickRendition } from '@/lib/media';
import { shortDate } from '@/lib/format';
import { PageHeader, VerifiedBadge } from '@/components/ui';
import type { OwnProfileView } from '@/lib/types';
import { ProfileForm } from './ProfileForm';
import { profileText } from './profile-text-receipt';
import { ProfileImageSlot } from './ProfileImageSlot';

export const metadata: Metadata = { title: 'Profile' };

/**
 * The creator's own profile: what people see on it, and the edit form for the parts that are theirs to change.
 *
 * One read (`GET /users/me`), whose avatar and cover come with short-lived signed renditions, and the writes are
 * the ordinary `PATCH /users/me/profile` the main app uses. The handle is changed in the main app, where its
 * cooldown and release hold are explained; switching between a personal and a creator or business account is not
 * something the API offers as self-service, so this page states which one the account is and does not offer a
 * switch that would be refused.
 */
export default async function ProfilePage() {
  const me = await api<OwnProfileView>('/api/v1/users/me');
  const avatar =
    me.avatar?.status === 'READY' ? pickRendition(me.avatar, ['MEDIUM', 'SMALL', 'THUMB']) : null;
  const cover =
    me.cover?.status === 'READY' ? pickRendition(me.cover, ['LARGE', 'MEDIUM', 'SMALL']) : null;
  const professional = me.canSchedulePosts === true;
  const editable = profileText(me);

  return (
    <>
      <PageHeader
        title="Profile"
        description="How your profile appears, and the details you can change."
      />

      <section
        className="nx-card mb-24 flex flex-wrap items-center gap-16 p-16"
        aria-label="Account"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-8">
            <span className="truncate text-lg font-semibold text-text">
              {me.displayName ?? me.handle ?? 'Your account'}
            </span>
            {me.verified ? <VerifiedBadge /> : null}
          </div>
          {me.handle ? <div className="text-sm text-text-muted">@{me.handle}</div> : null}
          {me.joinedAt ? (
            <div className="mt-4 text-xs text-text-subtle">Joined {shortDate(me.joinedAt)}</div>
          ) : null}
        </div>
        <dl className="ml-auto text-sm">
          <dt className="text-text-subtle">Account type</dt>
          <dd className="font-medium text-text">
            {professional ? 'Creator or business' : 'Personal'}
          </dd>
        </dl>
      </section>
      <p className="-mt-16 mb-24 text-xs text-text-subtle">
        Changing your account type or your handle isn’t available in Studio.
      </p>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Images
      </h2>
      <div className="nx-card mb-24 grid gap-24 p-16 sm:grid-cols-[auto_1fr]">
        <ProfileImageSlot
          slot="avatar"
          currentUrl={avatar?.url}
          initialAssetId={me.avatarMediaId ?? null}
          processing={Boolean(me.avatarMediaId) && me.avatar?.status !== 'READY'}
        />
        <ProfileImageSlot
          slot="cover"
          currentUrl={cover?.url}
          initialAssetId={me.coverMediaId ?? null}
          processing={Boolean(me.coverMediaId) && me.cover?.status !== 'READY'}
        />
      </div>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Details
      </h2>
      {editable ? (
        <ProfileForm profile={editable} />
      ) : (
        <p role="alert">Your own profile details could not be confirmed. Refresh before editing.</p>
      )}
    </>
  );
}
