'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString, formStringRaw } from '@/lib/form';
import type { MediaView, UploadTicket } from '@/lib/types';

/**
 * Profile writes: the text fields through `PATCH /users/me/profile`, and the avatar and cover through the ordinary
 * upload path — a ticket here, the bytes straight from the browser to storage, completion here, then the profile
 * patch. The bytes never pass through this server; only a few hundred bytes of JSON do.
 */

export interface ProfileFormState {
  error?: string;
  /** Per-field sentences from a `400 VALIDATION_FAILED`, keyed by the field name. */
  fieldErrors?: Record<string, string>;
  saved?: boolean;
}

/** The text fields the form edits, in the order the API documents them. */
const TEXT_FIELDS = [
  'displayName',
  'bio',
  'pronouns',
  'locationText',
  'websiteUrl',
  'workplace',
  'education',
] as const;

/**
 * Every field is sent: a value sets it and an empty string clears it, which is the API's three-valued PATCH. The
 * display name is the exception — it cannot be cleared, so a blank one is refused here with the server's own
 * reason rather than sent.
 */
export async function updateProfile(
  _previous: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const body: Record<string, string> = {};
  for (const field of TEXT_FIELDS) {
    // The bio keeps its line breaks; everything else is trimmed.
    body[field] =
      field === 'bio' ? formStringRaw(formData, field).trim() : formString(formData, field);
  }
  if (!body.displayName) {
    return { fieldErrors: { displayName: 'Your name can’t be empty.' } };
  }
  try {
    await api('/api/v1/users/me/profile', { method: 'PATCH', body });
  } catch (error) {
    if (error instanceof ApiError) {
      const fieldErrors = Object.fromEntries(
        error.fieldErrors.map((detail) => [detail.field, detail.message]),
      );
      return {
        error: error.fieldErrors.length > 0 ? 'Some details need fixing.' : error.readable,
        fieldErrors,
      };
    }
    return { error: 'We could not reach the API. Try again.' };
  }
  revalidatePath('/profile');
  revalidatePath('/', 'layout');
  return { saved: true };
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
