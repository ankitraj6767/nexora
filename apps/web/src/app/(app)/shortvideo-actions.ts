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
