'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { CaptionTrackView } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';

/**
 * Caption tracks on the author's own video — `POST`, `GET` and `DELETE` on a video's captions collection.
 *
 * The `.vtt` itself is uploaded like any asset (`text/vtt` ticket → PUT → complete, see `media-actions.ts`) and
 * processed asynchronously; only once it is `READY` can it be attached here. Ownership of both assets is the
 * server's to check, so these only validate shape.
 *
 * A validation refusal is reported with its per-field code as `code` (for example `CAPTION_MISSING_HEADER`,
 * `TOO_MANY`), so the panel can explain it in the reader's language rather than showing the envelope's
 * generic "validation failed".
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A well-formed-looking BCP-47 tag. The server canonicalises and has the final word. */
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,4}$/;

function failure(error: unknown, fallback: string, field?: string): ActionResult {
  if (error instanceof ApiError) {
    const fieldCode = field ? error.fieldCode(field) : undefined;
    return {
      ok: false,
      error: (field ? error.fieldMessage(field) : undefined) ?? error.message,
      code: fieldCode ?? error.code,
    };
  }
  return { ok: false, error: fallback };
}

/**
 * Attaches a processed caption file as `language`. Attaching a language that already has a track replaces it (the
 * server deletes the old file).
 */
export async function attachCaption(
  postId: string,
  videoAssetId: string,
  captionAssetId: string,
  language: string,
  label: string,
): Promise<ActionResult & { track?: CaptionTrackView }> {
  const tag = language.trim().replace(/_/g, '-');
  const name = label.trim();
  if (!UUID.test(postId) || !UUID.test(videoAssetId) || !UUID.test(captionAssetId)) {
    return { ok: false, error: 'We could not add those captions.' };
  }
  if (tag.length > 35 || !LANGUAGE.test(tag)) {
    return { ok: false, error: 'Use a language tag such as en, hi or pt-BR.', code: 'INVALID' };
  }
  const length = Array.from(name).length;
  if (length === 0 || length > 80) {
    return {
      ok: false,
      error: 'Labels are 1 to 80 characters.',
      code: length === 0 ? 'REQUIRED' : 'TOO_LONG',
    };
  }
  try {
    const track = await api<CaptionTrackView>(`/api/v1/media/${videoAssetId}/captions`, {
      method: 'POST',
      body: { captionAssetId, language: tag, label: name },
    });
    revalidatePath(`/p/${postId}`);
    return { ok: true, track };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'VALIDATION_FAILED') {
      const field = ['captionAssetId', 'language', 'label', 'assetId'].find(
        (candidate) => error.fieldCode(candidate) !== undefined,
      );
      return failure(error, 'We could not add those captions.', field);
    }
    return failure(error, 'We could not add those captions.');
  }
}

/** Removes one language's track and its file. Idempotent server-side. */
export async function removeCaption(
  postId: string,
  videoAssetId: string,
  language: string,
): Promise<ActionResult> {
  if (!UUID.test(postId) || !UUID.test(videoAssetId) || !LANGUAGE.test(language)) {
    return { ok: false, error: 'We could not remove those captions.' };
  }
  try {
    await api<void>(`/api/v1/media/${videoAssetId}/captions/${encodeURIComponent(language)}`, {
      method: 'DELETE',
    });
    revalidatePath(`/p/${postId}`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not remove those captions.');
  }
}
