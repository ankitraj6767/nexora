'use server';

import { api, ApiError } from '@/lib/api';
import type { GifResult, MediaView, Page, UploadTicket } from '@/lib/types';
import type { ActionResult } from './actions';
import { verifyCurrentStepUpScope } from './settings/security/step-up-actions';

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

export type UploadOwnerScope = { userId: string; binding: string };
const profileMediaReview = { ok: false, code: 'PROFILE_MEDIA_REVIEW' } as const;
const mediaUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function mediaJson(headers: Headers): boolean {
  const media = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    media !== null &&
    !media.includes(',') &&
    media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}
function scopedTicket(ticket: unknown): ticket is UploadTicket {
  if (!ticket || typeof ticket !== 'object' || Array.isArray(ticket)) return false;
  const row = ticket as Record<string, unknown>;
  if (
    typeof row.assetId !== 'string' ||
    !mediaUuid.test(row.assetId) ||
    typeof row.ticketId !== 'string' ||
    !mediaUuid.test(row.ticketId) ||
    row.method !== 'PUT' ||
    typeof row.url !== 'string' ||
    row.url.length > 8192 ||
    typeof row.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(row.expiresAt)) ||
    Date.parse(row.expiresAt) <= Date.now() ||
    !row.headers ||
    typeof row.headers !== 'object' ||
    Array.isArray(row.headers)
  )
    return false;
  if (
    Object.entries(row.headers).length > 32 ||
    Object.entries(row.headers).some(
      ([key, value]) =>
        !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key) ||
        typeof value !== 'string' ||
        /[\r\n]/.test(value),
    )
  )
    return false;
  try {
    const url = new URL(row.url);
    if (url.username || url.password || url.hash) return false;
    if (url.protocol === 'https:') return true;
    const configured = [
      process.env.NEXORA_WEB_ORIGIN,
      process.env.NEXORA_API_URL,
      'http://localhost:8080',
    ].find((value) => typeof value === 'string' && value.trim().length > 0);
    if (!configured) return false;
    const origin = new URL(configured);
    const loopback = (value: URL) =>
      value.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(value.hostname);
    return loopback(url) && loopback(origin);
  } catch {
    return false;
  }
}
/** The optional rendered owner marker is used only by profile/onboarding images. Generic
 * composer upload behavior remains unchanged when it is absent. */
export async function requestUploadTicket(
  contentType: string,
  byteSize: number,
  scope?: UploadOwnerScope,
): Promise<
  ActionResult & { ticket?: Pick<UploadTicket, 'assetId' | 'url' | 'method' | 'headers'> }
> {
  if (!Number.isFinite(byteSize) || byteSize <= 0)
    return { ok: false, error: 'That file is empty.' };
  try {
    if (scope && !(await verifyCurrentStepUpScope(scope.userId, scope.binding)).ok)
      return profileMediaReview;
    let complete = false;
    const ticket = await api<UploadTicket>('/api/v1/media/tickets', {
      method: 'POST',
      body: { contentType, byteSize },
      ...(scope
        ? {
            expectedStatus: 201,
            noRetry: true,
            rejectRedirect: true,
            boundedJsonBytes: 32768,
            onHeaders: (headers: Headers) => {
              complete = mediaJson(headers);
            },
          }
        : {}),
    });
    if (scope && (!complete || !scopedTicket(ticket))) return profileMediaReview;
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
    return scope ? profileMediaReview : failure(error, 'We could not start that upload.');
  }
}

export async function completeUpload(
  assetId: string,
  scope?: UploadOwnerScope,
): Promise<ActionResult & { media?: MediaView }> {
  try {
    if (
      scope &&
      (!mediaUuid.test(assetId) ||
        !(await verifyCurrentStepUpScope(scope.userId, scope.binding)).ok)
    )
      return profileMediaReview;
    let complete = false;
    const media = await api<MediaView>(`/api/v1/media/${encodeURIComponent(assetId)}/complete`, {
      method: 'POST',
      ...(scope
        ? {
            expectedStatus: 200,
            noRetry: true,
            rejectRedirect: true,
            boundedJsonBytes: 65536,
            onHeaders: (headers: Headers) => {
              complete = mediaJson(headers);
            },
          }
        : {}),
    });
    if (
      scope &&
      (!complete ||
        media?.id !== assetId ||
        media.kind !== 'IMAGE' ||
        !['UPLOADED', 'PROCESSING', 'READY'].includes(media.status ?? ''))
    )
      return profileMediaReview;
    return { ok: true, media };
  } catch (error) {
    return scope ? profileMediaReview : failure(error, 'We could not finish that upload.');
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
export async function discardMedia(
  assetId: string,
  scope?: UploadOwnerScope,
): Promise<ActionResult> {
  try {
    if (
      scope &&
      (!mediaUuid.test(assetId) ||
        !(await verifyCurrentStepUpScope(scope.userId, scope.binding)).ok)
    )
      return profileMediaReview;
    let complete = false;
    await api<void>(`/api/v1/media/${encodeURIComponent(assetId)}`, {
      method: 'DELETE',
      ...(scope
        ? {
            expectedStatus: 204,
            noRetry: true,
            rejectRedirect: true,
            onHeaders: (headers: Headers) => {
              complete = !headers.has('content-range');
            },
          }
        : {}),
    });
    if (scope && !complete) return profileMediaReview;
    return { ok: true };
  } catch (error) {
    return scope ? profileMediaReview : failure(error, 'We could not remove that photo.');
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

/**
 * GIF picker search, proxied by the API so the provider key never reaches the browser and safe search is forced
 * server-side. `q` blank means trending. Answers `NOT_IMPLEMENTED` when no provider is configured — the picker
 * only calls this when `capabilities.gifSearch` said it would work.
 */
export async function searchGifs(
  q: string,
  cursor?: string | null,
): Promise<ActionResult & { page?: Page<GifResult> }> {
  const query = q.trim().slice(0, 100);
  const params = new URLSearchParams({ limit: '24' });
  if (cursor) {
    params.set('cursor', cursor);
  }
  if (query) {
    params.set('q', query);
  }
  try {
    // Two literal paths rather than one interpolated segment, so verify-web-endpoints.sh can check each.
    const path = query
      ? `/api/v1/media/gifs/search?${params.toString()}`
      : `/api/v1/media/gifs/trending?${params.toString()}`;
    const page = await api<Page<GifResult>>(path);
    return { ok: true, page };
  } catch (error) {
    return failure(error, 'We could not load GIFs.');
  }
}

/**
 * Turns a provider GIF into the caller's own media asset: the API fetches it from the provider's CDN (and only
 * there) and runs it through the ordinary media pipeline. Only the provider id crosses the wire.
 */
export async function importGif(providerId: string): Promise<ActionResult & { media?: MediaView }> {
  try {
    const media = await api<MediaView>('/api/v1/media/gifs/import', {
      method: 'POST',
      body: { providerId },
    });
    return { ok: true, media };
  } catch (error) {
    return failure(error, 'We could not add that GIF.');
  }
}
