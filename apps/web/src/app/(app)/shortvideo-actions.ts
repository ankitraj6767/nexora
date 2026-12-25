'use server';

import { api } from '@/lib/api';
import type { MediaView, ProfileView, ShortVideoView } from '@/lib/types';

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

export type PublishReelResult =
  | { ok: true; id: string; postId: string }
  | { ok: false; error: string; unconfirmed?: boolean };

export async function publishReel(input: {
  expectedViewerId: string;
  mediaAssetId: string;
  durationMs: number;
  caption: string;
  audience: string;
  altText: string;
}): Promise<PublishReelResult> {
  const { ApiError } = await import('@/lib/api');
  const t = await (await import('@/i18n/server')).getT();
  const denied = { ok: false, error: t('reels.publishError') } as const;
  const unknown = { ok: false, error: t('reels.publishUnconfirmed'), unconfirmed: true } as const;
  if (
    !input ||
    typeof input.expectedViewerId !== 'string' ||
    !UUID_PATTERN.test(input.expectedViewerId) ||
    typeof input.mediaAssetId !== 'string' ||
    !UUID_PATTERN.test(input.mediaAssetId) ||
    !Number.isFinite(input.durationMs) ||
    input.durationMs <= 0 ||
    input.durationMs > 180_000 ||
    typeof input.caption !== 'string' ||
    input.caption.trim().length > REEL_CAPTION_MAX ||
    typeof input.altText !== 'string' ||
    !['PUBLIC', 'FOLLOWERS', 'FRIENDS'].includes(input.audience)
  ) {
    return denied;
  }
  // Not a mutation yet. A stale account must not publish a previous owner's draft.
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (me?.userId !== input.expectedViewerId) return denied;
  } catch {
    return denied;
  }
  const altText = input.altText.trim();
  const caption = input.caption.trim();
  if (altText) {
    try {
      const media = await api<MediaView>(`/api/v1/media/${input.mediaAssetId}/alt-text`, {
        method: 'PATCH',
        body: { altText },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      });
      if (media?.id !== input.mediaAssetId || media.kind !== 'VIDEO' || media.altText !== altText) {
        return { ok: false, error: t('reels.altTextUnconfirmed') };
      }
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof ApiError &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408
            ? (error.fieldMessage('altText') ?? error.message)
            : t('reels.altTextUnconfirmed'),
      };
    }
  }
  try {
    const reel = await api<ShortVideoView>('/api/v1/shortvideos', {
      method: 'POST',
      body: {
        mediaAssetId: input.mediaAssetId,
        durationMs: Math.max(1, Math.round(input.durationMs)),
        ...(caption ? { caption } : {}),
        audience: input.audience,
      },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
    // The post composer collapses runs of more than two newline characters. The transcoder
    // supplies the real duration; a processing asset is valid and does not mean video is ready.
    if (
      typeof reel?.id !== 'string' ||
      !UUID_PATTERN.test(reel.id) ||
      typeof reel.postId !== 'string' ||
      !UUID_PATTERN.test(reel.postId) ||
      reel.authorId !== input.expectedViewerId ||
      reel.media?.id !== input.mediaAssetId ||
      reel.media.kind !== 'VIDEO' ||
      reel.audience !== input.audience ||
      (reel.caption ?? '') !== caption.replace(/\n{3,}/g, '\n\n') ||
      !Number.isInteger(reel.durationMs) ||
      reel.durationMs <= 0 ||
      reel.durationMs > 180_000
    )
      return unknown;
    return { ok: true, id: reel.id, postId: reel.postId };
  } catch (error) {
    // A lost or contradictory 201 is not a refusal. The asset may now be claimed by a
    // durable reel; a client must check its own reels rather than repeat publication.
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    ) {
      return { ok: false, error: error.fieldMessage('durationMs') ?? error.message };
    }
    return unknown;
  }
}
