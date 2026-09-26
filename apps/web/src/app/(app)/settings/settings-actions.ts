'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import type { ActionResult } from '../actions';

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/**
 * Updates the viewer's own profile.
 *
 * <h2>Three-valued fields</h2>
 * The API's PATCH is deliberately three-valued: a field absent means "leave alone", present with a value
 * means "set", and present-but-empty means "clear". A form always submits every field, so this sends the
 * empty string for a cleared field rather than omitting it — omitting would make clearing a bio
 * impossible, which is exactly the case somebody deleting personal information needs.
 *
 * That is also why this does not strip empty values: the empty string is meaningful here.
 */
export async function updateProfile(
  _previous: ActionResult,
  data: FormData,
): Promise<ActionResult> {
  const field = (name: string): string => {
    const value = data.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };

  try {
    await api<ProfileView>('/api/v1/users/me/profile', {
      method: 'PATCH',
      body: {
        bio: field('bio'),
        pronouns: field('pronouns'),
        locationText: field('locationText'),
        websiteUrl: field('websiteUrl'),
        workplace: field('workplace'),
        education: field('education'),
      },
    });
  } catch (error) {
    return failure(error, 'We could not save your profile.');
  }

  revalidatePath('/settings/profile');
  // The profile page renders these fields, so it has to be invalidated too. Keyed by handle because
  // that is how the route is addressed.
  const handle = data.get('handle');
  if (typeof handle === 'string' && handle !== '') {
    revalidatePath(`/u/${handle}`);
  }
  return { ok: true };
}

/**
 * Applies a sparse privacy-settings update.
 *
 * <h2>Only changed keys are sent, and that is load-bearing</h2>
 * Every key included in the request becomes permanently **explicit** server-side, meaning it stops
 * following the product default forever. So submitting the whole form would mark all thirty settings
 * explicit the first time somebody toggled one, and silently opt them out of every future default
 * improvement — including ones that tighten privacy.
 *
 * The caller therefore diffs against what it rendered and sends only what moved. This is the single
 * most important detail on the settings screen and the easiest to get wrong.
 */
export async function updatePrivacySettings(
  changes: Record<string, string | boolean>,
): Promise<ActionResult> {
  if (Object.keys(changes).length === 0) {
    return { ok: true };
  }

  try {
    await api<unknown>('/api/v1/privacy/settings', {
      method: 'PATCH',
      body: { changes },
    });
  } catch (error) {
    return failure(error, 'We could not save those settings.');
  }

  revalidatePath('/settings/privacy');
  // Privacy changes alter what the feed and profile may show, so both are stale now.
  revalidatePath('/feed');
  return { ok: true };
}

/** Requests a full data export. The archive is built by a worker, so this returns immediately. */
export async function requestDataExport(): Promise<ActionResult> {
  try {
    await api<unknown>('/api/v1/users/me/export', { method: 'POST' });
  } catch (error) {
    return failure(error, 'We could not start your export.');
  }

  revalidatePath('/settings/account');
  return { ok: true };
}

/**
 * Sets or removes the avatar or cover. `mediaAssetId` is an upload the caller just completed; the API
 * refuses another account's asset, so an id alone cannot put somebody else's photo on this profile.
 */
export async function updateProfileImage(
  slot: 'avatar' | 'cover',
  mediaAssetId: string | null,
): Promise<ActionResult> {
  const body =
    slot === 'avatar'
      ? mediaAssetId
        ? { avatarMediaId: mediaAssetId }
        : { clearAvatar: true }
      : mediaAssetId
        ? { coverMediaId: mediaAssetId }
        : { clearCover: true };
  try {
    await api<ProfileView>('/api/v1/users/me/profile', { method: 'PATCH', body });
    revalidatePath('/settings/profile');
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not update that photo.');
  }
}
