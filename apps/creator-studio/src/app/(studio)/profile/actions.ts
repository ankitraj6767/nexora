'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import {
  TEXT_FIELDS,
  changedText,
  profileText,
  validProfileBase,
  sameLinks,
  matchesTextMutation,
  type TextValues,
  type ProfileText,
} from './profile-text-receipt';
import type { MediaView, UploadTicket } from '@/lib/types';

/**
 * Profile writes: the text fields through `PATCH /users/me/profile`, and the avatar and cover through the ordinary
 * upload path — a ticket here, the bytes straight from the browser to storage, completion here, then the profile
 * patch. The bytes never pass through this server; only a few hundred bytes of JSON do.
 */

export interface ProfileFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
  saved?: ProfileText;
  check?: true;
}
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
async function ownText(): Promise<ProfileText | null> {
  return profileText(await api<unknown>('/api/v1/users/me', READ));
}
export async function readProfileText(): Promise<ProfileFormState> {
  try {
    const saved = await ownText();
    if (saved) return { saved };
  } catch {
    /* no fallback to blank profile */
  }
  return { error: 'Your current profile could not be confirmed.' };
}
export async function updateProfile(
  base: ProfileText,
  draft: TextValues,
): Promise<ProfileFormState> {
  if (
    !validProfileBase(base) ||
    !draft ||
    TEXT_FIELDS.some((field) => typeof draft[field] !== 'string')
  )
    return { error: 'Open your own profile again before saving.' };
  if (!draft.displayName.trim())
    return { fieldErrors: { displayName: 'Your name can’t be empty.' } };
  const changes = changedText(base, draft);
  let latest: ProfileText | null;
  try {
    latest = await ownText();
  } catch {
    return { error: 'Your profile could not be checked. No change was attempted.' };
  }
  if (
    latest?.userId !== base.userId ||
    TEXT_FIELDS.some(
      (field) =>
        changes[field] !== undefined &&
        (latest.values[field] !== base.values[field] ||
          (field === 'websiteUrl' && !sameLinks(latest.links, base.links))),
    )
  ) {
    return {
      error:
        'Your profile changed since opening this form. No change was attempted. Check the current profile.',
      check: true,
    };
  }
  if (Object.keys(changes).length === 0) return { saved: latest };
  try {
    const result = profileText(
      await api<unknown>('/api/v1/users/me/profile', {
        method: 'PATCH',
        body: changes,
        expectedStatus: 200,
      }),
    );
    if (result && matchesTextMutation(latest, changes, result)) return { saved: result };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    ) {
      const fieldErrors = Object.fromEntries(
        error.fieldErrors.map((detail) => [detail.field, detail.message]),
      );
      return {
        error: error.fieldErrors.length > 0 ? 'Some details need fixing.' : error.readable,
        fieldErrors,
      };
    }
  }
  return {
    error:
      'The profile change could not be confirmed. Check your current profile before trying again.',
    check: true,
  };
}

export interface ActionOutcome {
  ok: boolean;
  error?: string;
}

/** Step one of an upload: a presigned ticket for exactly this type and size. */
export async function requestImageTicket(
  contentType: string,
  byteSize: number,
): Promise<
  ActionOutcome & { ticket?: Pick<UploadTicket, 'assetId' | 'url' | 'method' | 'headers'> }
> {
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    return { ok: false, error: 'That file is empty.' };
  }
  try {
    const ticket = await api<UploadTicket>('/api/v1/media/tickets', {
      method: 'POST',
      body: { contentType, byteSize },
    });
    return {
      ok: true,
      ticket: {
        assetId: ticket.assetId,
        url: ticket.url,
        method: ticket.method,
        headers: ticket.headers,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ApiError ? error.readable : 'We could not start that upload.',
    };
  }
}

/**
 * Step three: confirm the upload and attach it as the avatar or cover. The previous image is replaced only now, so
 * a failed upload never leaves somebody without one.
 */
export async function attachProfileImage(
  slot: 'avatar' | 'cover',
  assetId: string,
): Promise<ActionOutcome> {
  try {
    await api<MediaView>(`/api/v1/media/${encodeURIComponent(assetId)}/complete`, {
      method: 'POST',
    });
    await api('/api/v1/users/me/profile', {
      method: 'PATCH',
      body: slot === 'avatar' ? { avatarMediaId: assetId } : { coverMediaId: assetId },
    });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ApiError ? error.readable : 'We could not use that image. Try again.',
    };
  }
  revalidatePath('/profile');
  revalidatePath('/library');
  return { ok: true };
}

export async function removeProfileImage(slot: 'avatar' | 'cover'): Promise<ActionOutcome> {
  try {
    await api('/api/v1/users/me/profile', {
      method: 'PATCH',
      body: slot === 'avatar' ? { clearAvatar: true } : { clearCover: true },
    });
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof ApiError ? error.readable : 'We could not remove that image. Try again.',
    };
  }
  revalidatePath('/profile');
  revalidatePath('/library');
  return { ok: true };
}
