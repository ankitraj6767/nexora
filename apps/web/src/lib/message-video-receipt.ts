import type { MediaView, MessageView } from './types';
import {
  exactDocumentTicket,
  validDocumentScope,
  type DocumentAsset,
  type DocumentAttempt,
  type DocumentConfig,
  type DocumentScope,
  type DocumentSelection,
  type DocumentStatus,
} from './message-document-receipt';
import { ACCEPTED_VIDEO_TYPES, MAX_VIDEO_BYTES } from './upload-client';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STATES: readonly unknown[] = [
  'PENDING',
  'UPLOADED',
  'PROCESSING',
  'READY',
  'FAILED',
  'REJECTED',
];
const RUNG = /^HLS_(360|480|720|1080)$/;
const PLAYLIST = 'application/vnd.apple.mpegurl';
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export function videoAttachmentConfig(enabled: unknown): DocumentConfig | null {
  return enabled === true
    ? { allowedTypes: [...ACCEPTED_VIDEO_TYPES], maxBytes: MAX_VIDEO_BYTES }
    : null;
}
export function validVideoSelection(selection: DocumentSelection): boolean {
  return (
    !!selection &&
    typeof selection.contentType === 'string' &&
    (ACCEPTED_VIDEO_TYPES as readonly string[]).includes(selection.contentType) &&
    positive(selection.byteSize) &&
    selection.byteSize <= MAX_VIDEO_BYTES
  );
}
export function validVideoAsset(asset: DocumentAsset): boolean {
  return validVideoSelection(asset) && uuid(asset.assetId);
}
export function validVideoAttempt(attempt: DocumentAttempt): boolean {
  return validVideoAsset(attempt) && uuid(attempt.clientId);
}
export function exactVideoTicket(
  raw: unknown,
  selection: DocumentSelection,
  allowLoopback: boolean,
  now = Date.now(),
) {
  return validVideoSelection(selection)
    ? exactDocumentTicket(raw, selection, allowLoopback, now)
    : null;
}
function signedUrl(raw: unknown, allowLoopback: boolean): URL | null {
  if (typeof raw !== 'string' || raw.length > 8192) return null;
  try {
    const url = new URL(raw);
    return !url.username &&
      !url.password &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (allowLoopback &&
          url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      ? url
      : null;
  } catch {
    return null;
  }
}
function future(raw: unknown, now: number): boolean {
  return typeof raw === 'string' && Number.isFinite(Date.parse(raw)) && Date.parse(raw) > now;
}
/** Native READY proves actual HLS output, not equality with original upload bytes (transcode creates new bytes). */
export function exactVideoMedia(
  raw: MediaView | undefined,
  asset: DocumentAsset,
  allowLoopback: boolean,
  now = Date.now(),
): DocumentStatus | null {
  if (
    !validVideoAsset(asset) ||
    raw?.id !== asset.assetId ||
    raw.kind !== 'VIDEO' ||
    raw.contentType !== asset.contentType ||
    !STATES.includes(raw.status)
  )
    return null;
  if (raw.status !== 'READY') return raw.status as DocumentStatus;
  if (
    !positive(raw.width) ||
    !positive(raw.height) ||
    !positive(raw.durationMs) ||
    !Array.isArray(raw.renditions) ||
    raw.renditions.length < 3 ||
    raw.renditions.length > 6
  )
    return null;
  const seen = new Set<string>();
  let master = false,
    poster = false,
    rungs = 0;
  for (const rendition of raw.renditions) {
    if (
      !rendition ||
      typeof rendition.variant !== 'string' ||
      seen.has(rendition.variant) ||
      !future(rendition.expiresAt, now)
    )
      return null;
    const url = signedUrl(rendition.url, allowLoopback);
    if (!url) return null;
    seen.add(rendition.variant);
    if (rendition.variant === 'POSTER') {
      if (
        rendition.contentType !== 'image/jpeg' ||
        !positive(rendition.byteSize) ||
        !positive(rendition.width) ||
        !positive(rendition.height)
      )
        return null;
      poster = true;
    } else if (rendition.variant === 'HLS') {
      if (
        rendition.contentType !== PLAYLIST ||
        url.pathname !== `/api/v1/media/${asset.assetId}/hls/master.m3u8` ||
        rendition.width !== raw.width ||
        rendition.height !== raw.height
      )
        return null;
      master = true;
    } else {
      const rung = RUNG.exec(rendition.variant)?.[1];
      if (
        !rung ||
        rendition.contentType !== PLAYLIST ||
        url.pathname !== `/api/v1/media/${asset.assetId}/hls/${rung}.m3u8` ||
        !positive(rendition.byteSize) ||
        !positive(rendition.width) ||
        !positive(rendition.height)
      )
        return null;
      rungs++;
    }
  }
  return poster && master && rungs > 0 ? 'READY' : null;
}
export function exactSentVideo(
  message: MessageView | undefined,
  scope: DocumentScope,
  attempt: DocumentAttempt,
  allowLoopback: boolean,
  now = Date.now(),
): boolean {
  return (
    validDocumentScope(scope) &&
    validVideoAttempt(attempt) &&
    !!message &&
    uuid(message.id) &&
    message.conversationId === scope.conversationId &&
    message.senderId === scope.viewerId &&
    message.clientId === attempt.clientId &&
    message.kind === 'VIDEO' &&
    (message.body ?? '') === '' &&
    message.replyToMessageId == null &&
    message.deletedForEveryone === false &&
    message.editedFlag === false &&
    message.pendingReview === false &&
    Array.isArray(message.media) &&
    message.media.length === 1 &&
    exactVideoMedia(message.media[0], attempt, allowLoopback, now) === 'READY'
  );
}
