import type { Metadata } from 'next';
import { shortDate } from '@/lib/format';
import { AccessNotice, ErrorNote, PageHeader, VerifiedBadge } from '@/components/ui';
import { ProfileForm } from './ProfileForm';
import { ProfileImageSlot } from './ProfileImageSlot';
import { readProfile } from './profile-read';

export const metadata: Metadata = { title: 'Profile' };

/**
 * The creator's own profile: what people see on it, and the edit form for the parts that are theirs to change.
 *
 * One read (`GET /users/me`), whose avatar and cover come with short-lived signed renditions, and the writes are
 * the ordinary `PATCH /users/me/profile` the main app uses. The handle is changed in the main app, where its
 * cooldown and release hold are explained. Scheduling capability comes from the current self-read, not inferred account type.
 */
export default async function ProfilePage() {
  const result = await readProfile();
  if (result.status !== 'ready')
    return (
      <>
        <PageHeader title="Profile" />
        {result.status === 'denied' ? (
          <AccessNotice what="your profile" />
        ) : (
          <ErrorNote message="Your own profile could not be confirmed. Refresh before editing." />
        )}
      </>
    );
  const { ownerId, summary, text: editable, avatar, cover } = result.profile;

  return (
    <>
      <PageHeader
        title="Profile"
        description="How your profile appears, and the details you can change."
      />

      {summary ? (
        <section
          className="nx-card mb-24 flex flex-wrap items-center gap-16 p-16"
          aria-label="Account"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-8">
              <span className="truncate text-lg font-semibold text-text">
                {summary.displayName ?? summary.handle ?? 'Your account'}
              </span>
              {summary.verified ? <VerifiedBadge /> : null}
            </div>
            {summary.handle ? (
              <div className="text-sm text-text-muted">@{summary.handle}</div>
            ) : null}
            {summary.joinedAt ? (
              <div className="mt-4 text-xs text-text-subtle">
                Joined {shortDate(summary.joinedAt)}
              </div>
            ) : null}
          </div>
          <dl className="ml-auto text-sm">
            <dt className="text-text-subtle">Post scheduling</dt>
            <dd className="font-medium text-text">
              {summary.canSchedule === true
                ? 'Available'
                : summary.canSchedule === false
                  ? 'Not available'
                  : 'Not confirmed'}
            </dd>
          </dl>
        </section>
      ) : (
        <ErrorNote message="Your profile account summary could not be confirmed." />
      )}
      <p className="-mt-16 mb-24 text-xs text-text-subtle">
        Changing your account type or your handle isn’t available in Studio.
      </p>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Images
      </h2>
      <div className="nx-card mb-24 grid gap-24 p-16 sm:grid-cols-[auto_1fr]">
        {avatar ? (
          <div>
            <ProfileImageSlot
              key={ownerId + ':avatar'}
              ownerId={ownerId}
              slot="avatar"
              currentUrl={avatar.url}
              initialAssetId={avatar.assetId}
              processing={avatar.processing}
            />
            {avatar.note ? <p className="mt-4 text-xs text-text-muted">{avatar.note}</p> : null}
          </div>
        ) : (
          <ErrorNote message="Your current profile photo could not be confirmed. Refresh before changing it." />
        )}
        {cover ? (
          <div>
            <ProfileImageSlot
              key={ownerId + ':cover'}
              ownerId={ownerId}
              slot="cover"
              currentUrl={cover.url}
              initialAssetId={cover.assetId}
              processing={cover.processing}
            />
            {cover.note ? <p className="mt-4 text-xs text-text-muted">{cover.note}</p> : null}
          </div>
        ) : (
          <ErrorNote message="Your current cover image could not be confirmed. Refresh before changing it." />
        )}
      </div>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Details
      </h2>
      {editable ? (
        <ProfileForm key={ownerId} profile={editable} />
      ) : (
        <p role="alert">Your own profile details could not be confirmed. Refresh before editing.</p>
      )}
    </>
  );
}
