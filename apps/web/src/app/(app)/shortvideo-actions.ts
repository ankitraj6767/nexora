'use server';

import { api } from '@/lib/api';

/**
 * Short-video watch telemetry.
 *
 * Fire-and-forget: a failed telemetry post must never surface to the viewer or block the UI, so this
 * swallows errors and returns nothing. The event vocabulary mirrors the server's `WatchEventType`.
 * `IMPRESSION` means the item genuinely entered the viewport — the client fires it from an
 * IntersectionObserver, not on mount — so the count means what it says.
 */
export type WatchEvent =
  | 'IMPRESSION'
  | 'START'
  | 'P25'
  | 'P50'
  | 'P75'
  | 'COMPLETE'
  | 'REPLAY'
  | 'SKIP'
  | 'REBUFFER';

export async function recordWatch(itemId: string, type: WatchEvent): Promise<void> {
  try {
    await api<{ accepted: number }>(`/api/v1/shortvideos/${encodeURIComponent(itemId)}/watch`, {
      method: 'POST',
      body: { events: [{ type }] },
    });
  } catch {
    // Telemetry is not a user action. Losing an event is invisible and harmless.
  }
}

/**
 * Publishes a reel from an uploaded video. The video keeps transcoding after this returns; the reel shows
 * "Processing video…" until it is ready. `durationMs` is the browser's measurement — the server replaces it with
 * its own once the video is probed, and refuses anything over three minutes either way.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `shortvideo_item.caption`'s bound; the post body limit is higher, and the stricter one applies to a reel. */
const REEL_CAPTION_MAX = 2000;

export type EditReelResult = { ok: true } | { ok: false; error: string; captionSaved?: string };

async function refreshEditedReel(postId: string) {
  const { revalidatePath } = await import('next/cache');
  revalidatePath('/reels');
  revalidatePath(`/p/${postId}`);
}

/**
 * Edits the viewer's own reel: the caption and the video's alt text.
 *
 * A reel's caption *is* its companion post's body (`ShortVideoProjector`), so the caption goes through
 * `PATCH /posts/{postId}` — one edit path, the same 24-hour window and the same "edited" marker as any post, and
 * hashtags re-extracted server-side. The server refuses an empty body, so a caption can be changed but not
 * removed. Alt text is on the media asset. Ownership is the server's check on both routes; a stranger's ids
 * answer 404/403.
 */
export async function editReel(input: {
  itemId: string;
  postId: string;
  caption?: string;
  mediaId?: string;
  altText?: string;
}): Promise<EditReelResult> {
  const { ApiError } = await import('@/lib/api');
  const { getT } = await import('@/i18n/server');
  const t = await getT();
  if (!UUID_PATTERN.test(input.itemId) || !UUID_PATTERN.test(input.postId)) {
    return { ok: false, error: t('reels.editError') };
  }
  let captionSaved: string | undefined;
  let editingAltText = false;
  try {
    if (input.caption !== undefined) {
      const caption = input.caption.trim();
      if (caption === '') {
        return { ok: false, error: t('reels.captionRequired') };
      }
      if (Array.from(caption).length > REEL_CAPTION_MAX) {
        return { ok: false, error: t('reels.captionTooLong', { max: REEL_CAPTION_MAX }) };
      }
      const updated = await api<{ body?: string }>(`/api/v1/posts/${input.postId}`, {
        method: 'PATCH',
        body: { body: caption },
      });
      if (typeof updated?.body === 'string') captionSaved = updated.body;
    }
    if (input.altText !== undefined && input.mediaId && UUID_PATTERN.test(input.mediaId)) {
      editingAltText = true;
      await api(`/api/v1/media/${input.mediaId}/alt-text`, {
        method: 'PATCH',
        body: { altText: input.altText.trim() },
      });
    }
  } catch (error) {
    // The second write is independent. A refusal or lost response cannot undo the first receipt.
    if (editingAltText && captionSaved !== undefined) await refreshEditedReel(input.postId);

    const message =
      error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408
        ? (error.fieldMessage(editingAltText ? 'altText' : 'body') ?? error.message)
        : t(editingAltText ? 'reels.altTextUnconfirmed' : 'reels.editUnconfirmed');
    return {
      ok: false,
      error: message,
      ...(editingAltText && captionSaved !== undefined ? { captionSaved } : {}),
    };
  }
  await refreshEditedReel(input.postId);
  return { ok: true };
}

/** Deletes the viewer's own reel (`DELETE /shortvideos/{id}`), which removes its companion post too. */
export async function deleteReel(itemId: string): Promise<{ ok: boolean; error?: string }> {
  const { ApiError } = await import('@/lib/api');
  const { getT } = await import('@/i18n/server');
  if (!UUID_PATTERN.test(itemId)) {
    return { ok: false, error: (await getT())('reels.deleteError') };
  }
  try {
    await api<void>(`/api/v1/shortvideos/${itemId}`, { method: 'DELETE' });
    const { revalidatePath } = await import('next/cache');
    revalidatePath('/reels');
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: (await getT())('reels.deleteError') };
  }
}

export async function publishReel(input: {
  mediaAssetId: string;
  durationMs: number;
  caption: string;
  audience: string;
  altText: string;
}): Promise<{ ok: boolean; error?: string; id?: string }> {
  const { ApiError } = await import('@/lib/api');
  try {
    if (input.altText.trim()) {
      await api(`/api/v1/media/${encodeURIComponent(input.mediaAssetId)}/alt-text`, {
        method: 'PATCH',
        body: { altText: input.altText.trim() },
      });
    }
    const reel = await api<{ id: string }>('/api/v1/shortvideos', {
      method: 'POST',
      body: {
        mediaAssetId: input.mediaAssetId,
        durationMs: Math.max(1, Math.round(input.durationMs)),
        ...(input.caption.trim() ? { caption: input.caption.trim() } : {}),
        audience: input.audience,
      },
    });
    const { revalidatePath } = await import('next/cache');
    revalidatePath('/reels');
    return { ok: true, id: reel.id };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.fieldMessage('durationMs') ?? error.message };
    }
    return { ok: false, error: 'We could not publish your reel. Try again.' };
  }
}
