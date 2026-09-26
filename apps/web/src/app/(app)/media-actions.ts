'use server';

import { api, ApiError } from '@/lib/api';
import type { MediaView, UploadTicket } from '@/lib/types';
import type { ActionResult } from './actions';

/**
 * The server half of an upload. Brief §11: bytes never pass through this server.
 *
 * The browser asks here for a ticket (authorised with the session cookie, which only this server can read),
 * PUTs the file straight to object storage with the presigned URL, then asks here to complete it. So the only
 * thing that crosses the BFF is a few hundred bytes of JSON, whatever the size of the photo.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

export async function requestUploadTicket(
  contentType: string,
  byteSize: number,
): Promise<
  ActionResult & { ticket?: Pick<UploadTicket, 'assetId' | 'url' | 'method' | 'headers'> }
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
    return failure(error, 'We could not start that upload.');
  }
}

export async function completeUpload(
  assetId: string,
): Promise<ActionResult & { media?: MediaView }> {
  try {
    const media = await api<MediaView>(`/api/v1/media/${encodeURIComponent(assetId)}/complete`, {
      method: 'POST',
    });
    return { ok: true, media };
  } catch (error) {
    return failure(error, 'We could not finish that upload.');
  }
}

export async function readMedia(assetId: string): Promise<ActionResult & { media?: MediaView }> {
  try {
    const media = await api<MediaView>(`/api/v1/media/${encodeURIComponent(assetId)}`);
    return { ok: true, media };
  } catch (error) {
    return failure(error, 'We could not check that photo.');
  }
}

/** Removes an attachment the user took back out of the composer, so its bytes do not linger. */
export async function discardMedia(assetId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/media/${encodeURIComponent(assetId)}`, { method: 'DELETE' });
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not remove that photo.');
  }
}

/** Sets or clears a photo's description. Blank clears it; no description is generated to fill the gap. */
export async function setMediaAltText(assetId: string, altText: string): Promise<ActionResult> {
  try {
    await api<MediaView>(`/api/v1/media/${encodeURIComponent(assetId)}/alt-text`, {
      method: 'PATCH',
      body: { altText: altText.trim().slice(0, 1000) },
    });
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not save that description.');
  }
}
