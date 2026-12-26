'use server';

import { api } from '@/lib/api';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import { exactCommentGif } from '@/lib/comment-receipt';
import type { MediaView, MetaConfig, UploadTicket } from '@/lib/types';

const read = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function commentGifCapabilities(postId: string, viewerId: string) {
  try {
    if (!(await verifyCurrentPostOwner(postId, viewerId))) return null;
    const config = await api<MetaConfig>('/api/v1/meta/config', read);
    if (config?.capabilities?.gifComments !== true) return null;
    return {
      searchEnabled: config.capabilities.gifSearch === true,
      provider: typeof config.gifProvider === 'string' ? config.gifProvider : null,
    };
  } catch {
    return null;
  }
}

/** Exact owner-bound upload initiation; the browser sends bytes straight to the presigned PUT. */
export async function startCommentGif(postId: string, viewerId: string, byteSize: number) {
  if (
    !Number.isSafeInteger(byteSize) ||
    byteSize <= 0 ||
    !(await commentGifCapabilities(postId, viewerId))
  )
    return null;
  try {
    const ticket = await api<UploadTicket>('/api/v1/media/tickets', {
      method: 'POST',
      body: { contentType: 'image/gif', byteSize },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    return UUID.test(ticket?.assetId ?? '') &&
      ticket.method === 'PUT' &&
      typeof ticket.url === 'string' &&
      /^https?:\/\//.test(ticket.url) &&
      ticket.headers &&
      Number.isFinite(Date.parse(ticket.expiresAt))
      ? { assetId: ticket.assetId, url: ticket.url, headers: ticket.headers }
      : null;
  } catch {
    return null;
  }
}

export async function finishCommentGif(postId: string, viewerId: string, assetId: string) {
  if (!UUID.test(assetId) || !(await commentGifCapabilities(postId, viewerId))) return null;
  try {
    const media = await api<MediaView>(`/api/v1/media/${assetId}/complete`, {
      method: 'POST',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    return media?.id === assetId && media.kind === 'GIF' ? media : null;
  } catch {
    return null;
  }
}

export async function importCommentGif(postId: string, viewerId: string, providerId: string) {
  const enabled = await commentGifCapabilities(postId, viewerId);
  if (
    !enabled?.searchEnabled ||
    typeof providerId !== 'string' ||
    !providerId.trim() ||
    providerId.length > 200
  )
    return null;
  try {
    const media = await api<MediaView>('/api/v1/media/gifs/import', {
      method: 'POST',
      body: { providerId },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    return UUID.test(media?.id ?? '') && media.kind === 'GIF' ? media : null;
  } catch {
    return null;
  }
}

export async function readCommentGif(postId: string, viewerId: string, assetId: string) {
  if (!UUID.test(assetId) || !(await commentGifCapabilities(postId, viewerId))) return null;
  try {
    const media = await api<MediaView>(`/api/v1/media/${assetId}`, read);
    return media?.id === assetId && media.kind === 'GIF' ? media : null;
  } catch {
    return null;
  }
}

export async function readyCommentGif(postId: string, viewerId: string, assetId: string) {
  const media = await readCommentGif(postId, viewerId, assetId);
  return exactCommentGif(media, assetId);
}
