'use server';

import { api } from '@/lib/api';
import { confirmedOwnPostAuthor, confirmedPostEditReceipt } from '@/lib/post-edit-receipt';
import type { MediaView, PostView, ProfileView, ShortVideoView } from '@/lib/types';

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

export type ReelScope = {
  itemId: string;
  postId: string;
  expectedViewerId: string;
  mediaId: string;
};
export type EditReelInput = ReelScope & {
  baseCaption: string;
  baseAltText: string;
  caption?: string;
  altText?: string;
};
type EditReceipt = { captionSaved?: string; altTextSaved?: string };
export type EditReelResult =
  | ({ ok: true } & EditReceipt)
  | ({ ok: false; error: string; unconfirmed?: boolean } & EditReceipt);
const readOptions = { expectedStatus: 200, rejectRedirect: true } as const;

function validScope(scope: ReelScope): boolean {
  return (
    !!scope &&
    [scope.itemId, scope.postId, scope.expectedViewerId, scope.mediaId].every(
      (value) => typeof value === 'string' && UUID_PATTERN.test(value),
    )
  );
}
function exactMedia(media: MediaView | undefined, id: string, altText?: string): boolean {
  return (
    media?.id === id &&
    media.kind === 'VIDEO' &&
    (altText === undefined || (media.altText ?? '') === altText)
  );
}

/** Resolve the exact current owner and live reel association, never trusting independent caller IDs. */
async function ownReel(scope: ReelScope): Promise<ShortVideoView | null> {
  if (!validScope(scope)) return null;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', readOptions);
    if (me?.userId !== scope.expectedViewerId) return null;
    const reel = await api<ShortVideoView>(`/api/v1/shortvideos/${scope.itemId}`, readOptions);
    return reel?.id === scope.itemId &&
      reel.postId === scope.postId &&
      reel.authorId === scope.expectedViewerId &&
      exactMedia(reel.media, scope.mediaId)
      ? reel
      : null;
  } catch {
    return null;
  }
}

async function refreshEditedReel(postId: string) {
  const { revalidatePath } = await import('next/cache');
  revalidatePath('/reels');
  revalidatePath(`/p/${postId}`);
}

/** Independently confirm the companion post and video asset association and compare the submitted
 * base before either sparse write. Backend authorization and edit window stay authoritative.
 * This is a preflight, not an atomic same-field version condition. A lost or malformed write
 * never triggers another write or a retry; a confirmed first receipt remains truthful. */
export async function editReel(input: EditReelInput): Promise<EditReelResult> {
  const { ApiError } = await import('@/lib/api');
  const { getT } = await import('@/i18n/server');
  const t = await getT();
  if (
    !validScope(input) ||
    typeof input.baseCaption !== 'string' ||
    typeof input.baseAltText !== 'string' ||
    (input.caption !== undefined && typeof input.caption !== 'string') ||
    (input.altText !== undefined && typeof input.altText !== 'string') ||
    (input.caption === undefined && input.altText === undefined)
  ) {
    return { ok: false, error: t('reels.editUnconfirmed'), unconfirmed: true };
  }
  const caption = input.caption?.trim();
  const altText = input.altText?.trim();
  if (caption === '') return { ok: false, error: t('reels.captionRequired') };
  if (caption !== undefined && Array.from(caption).length > REEL_CAPTION_MAX)
    return { ok: false, error: t('reels.captionTooLong', { max: REEL_CAPTION_MAX }) };
  if (altText !== undefined && Array.from(altText).length > 1000)
    return { ok: false, error: t('reels.editError') };
  const reel = await ownReel(input);
  if (
    !reel ||
    (caption !== undefined && (reel.caption ?? '') !== input.baseCaption) ||
    (altText !== undefined && !exactMedia(reel.media, input.mediaId, input.baseAltText))
  )
    return { ok: false, error: t('reels.editUnconfirmed'), unconfirmed: true };
  let post: PostView;
  try {
    post = await api<PostView>(`/api/v1/posts/${input.postId}`, readOptions);
    if (
      post?.id !== input.postId ||
      !confirmedOwnPostAuthor(post, input.expectedViewerId) ||
      post.state !== 'PUBLISHED' ||
      post.communityRemoval ||
      post.archivedAt ||
      !post.media?.some((media) =>
        exactMedia(media, input.mediaId, altText === undefined ? undefined : input.baseAltText),
      ) ||
      (caption !== undefined && (post.body ?? '') !== input.baseCaption)
    )
      return { ok: false, error: t('reels.editUnconfirmed'), unconfirmed: true };
    if (altText !== undefined) {
      const asset = await api<MediaView>(`/api/v1/media/${input.mediaId}`, readOptions);
      if (!exactMedia(asset, input.mediaId, input.baseAltText))
        return { ok: false, error: t('reels.altTextUnconfirmed'), unconfirmed: true };
    }
  } catch {
    return { ok: false, error: t('reels.editUnconfirmed'), unconfirmed: true };
  }

  const receipt: EditReceipt = {};
  let editingAltText = false;
  try {
    if (caption !== undefined) {
      const updated = await api<PostView>(`/api/v1/posts/${input.postId}`, {
        method: 'PATCH',
        body: { body: caption },
        ...readOptions,
        noRetry: true,
      });
      if (
        !confirmedPostEditReceipt(
          updated,
          {
            postId: input.postId,
            viewerId: input.expectedViewerId,
            state: 'PUBLISHED',
            previousEditedAt: post.editedAt,
          },
          { body: caption },
        ) ||
        !updated.media?.some((media) => exactMedia(media, input.mediaId))
      ) {
        return { ok: false, error: t('reels.editUnconfirmed'), unconfirmed: true };
      }
      receipt.captionSaved = updated.body;
    }
    if (altText !== undefined) {
      editingAltText = true;
      const updated = await api<MediaView>(`/api/v1/media/${input.mediaId}/alt-text`, {
        method: 'PATCH',
        body: { altText },
        ...readOptions,
        noRetry: true,
      });
      if (!exactMedia(updated, input.mediaId, altText)) {
        if (receipt.captionSaved !== undefined) await refreshEditedReel(input.postId);
        return { ok: false, error: t('reels.altTextUnconfirmed'), unconfirmed: true, ...receipt };
      }
      receipt.altTextSaved = altText;
    }
  } catch (error) {
    if (receipt.captionSaved !== undefined) await refreshEditedReel(input.postId);
    const definite = error instanceof ApiError && [400, 403, 422].includes(error.status);
    return {
      ok: false,
      error: definite
        ? (error.fieldMessage(editingAltText ? 'altText' : 'body') ?? error.message)
        : t(editingAltText ? 'reels.altTextUnconfirmed' : 'reels.editUnconfirmed'),
      ...(definite ? {} : { unconfirmed: true }),
      ...receipt,
    };
  }
  await refreshEditedReel(input.postId);
  return { ok: true, ...receipt };
}

/** Own reel delete uses only the exact 204 receipt, with no retry or optimistic disappearance. */
export async function deleteReel(
  scope: ReelScope,
): Promise<{ ok: boolean; error?: string; unconfirmed?: boolean }> {
  const { ApiError } = await import('@/lib/api');
  const t = await (await import('@/i18n/server')).getT();
  if (!(await ownReel(scope)))
    return { ok: false, error: t('reels.deleteUnconfirmed'), unconfirmed: true };
  try {
    await api<void>(`/api/v1/shortvideos/${scope.itemId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    // Native confirmed navigation reads current server state, without coupling the receipt to Flight.
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 422].includes(error.status))
      return { ok: false, error: error.message };
    return { ok: false, error: t('reels.deleteUnconfirmed'), unconfirmed: true };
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
