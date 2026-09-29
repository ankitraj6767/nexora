'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString, formStringRaw } from '@/lib/form';
import type { MediaView } from '@/lib/types';

/** Media library writes: the existing owner-only alt-text and delete routes, nothing more. */

export interface AltTextState {
  error?: string;
  saved?: string;
}

/** `PATCH /media/{id}/alt-text`. Blank clears the description; nothing is generated to fill the gap. */
export async function saveAltText(
  _previous: AltTextState,
  formData: FormData,
): Promise<AltTextState> {
  const assetId = formString(formData, 'assetId');
  const altText = formStringRaw(formData, 'altText').trim();
  if (!assetId) {
    return { error: 'Nothing to describe.' };
  }
  try {
    const media = await api<MediaView>(`/api/v1/media/${encodeURIComponent(assetId)}/alt-text`, {
      method: 'PATCH',
      body: { altText },
    });
    revalidatePath('/library');
    return { saved: media.altText ?? '' };
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.status === 404 ? 'That file is no longer available.' : error.readable };
    }
    return { error: 'We could not save that description. Try again.' };
  }
}

export interface DeleteMediaState {
  error?: string;
  done?: string;
}

/** `DELETE /media/{id}`. The bytes are removed; a post that used it shows the image as missing. */
export async function deleteMedia(
  _previous: DeleteMediaState,
  formData: FormData,
): Promise<DeleteMediaState> {
  const assetId = formString(formData, 'assetId');
  if (!assetId) {
    return { error: 'Nothing to delete.' };
  }
  try {
    await api<void>(`/api/v1/media/${encodeURIComponent(assetId)}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.status === 404 ? 'That file is already gone.' : error.readable };
    }
    return { error: 'We could not delete that file. Try again.' };
  }
  revalidatePath('/library');
  revalidatePath('/profile');
  return { done: 'Deleted' };
}
