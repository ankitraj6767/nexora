import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { ProfileForm } from './ProfileForm';
import { ProfileImages } from './ProfileImages';

export const metadata: Metadata = { title: 'Edit profile' };

/**
 * Edit your own profile.
 *
 * Reads through `/users/me`, which is never gated — an account can always see itself — so every field
 * arrives at its true value rather than the projection a stranger would get. That distinction matters
 * here: reading through the public endpoint would show a withheld field as empty, and saving the form
 * would then erase it.
 */
export default async function EditProfilePage() {
  const me = await api<ProfileView>('/api/v1/users/me');

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Edit profile</h1>
      </div>

      <ProfileImages
        avatar={me.avatar}
        cover={me.cover}
        displayName={me.displayName ?? me.handle ?? ''}
      />

      <ProfileForm
        handle={me.handle ?? ''}
        displayName={me.displayName ?? ''}
        bio={me.bio ?? ''}
        pronouns={me.pronouns ?? ''}
        locationText={me.locationText ?? ''}
        websiteUrl={me.websiteUrl ?? ''}
        workplace={me.workplace ?? ''}
        education={me.education ?? ''}
      />
    </div>
  );
}
