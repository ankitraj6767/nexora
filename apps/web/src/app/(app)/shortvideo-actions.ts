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
