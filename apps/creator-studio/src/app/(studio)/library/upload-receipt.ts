import { isUuid } from '../content/post-receipt';

export const VISUAL_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
  'image/gif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
] as const;

export function acceptsVisual(type: string, size: number): boolean {
  return (
    (VISUAL_TYPES as readonly string[]).includes(type) && Number.isSafeInteger(size) && size > 0
  );
}
export type LibraryTicket = {
  assetId: string;
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
};
export type UploadStatus = 'PENDING' | 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED' | 'REJECTED';
export type LibraryUpload = { assetId: string; status: UploadStatus };
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function checkedTicket(raw: unknown): LibraryTicket | null {
  const ticket = record(raw);
  const headers = record(ticket?.headers);
  if (
    !ticket ||
    !isUuid(ticket.assetId) ||
    !isUuid(ticket.ticketId) ||
    ticket.method !== 'PUT' ||
    typeof ticket.url !== 'string' ||
    !headers ||
    typeof ticket.expiresAt !== 'string' ||
    !(Date.parse(ticket.expiresAt) > Date.now())
  )
    return null;
  try {
    const url = new URL(ticket.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
      return null;
    // Host and length are supplied by the browser itself. Never forward user-session headers.
    if (
      Object.entries(headers).some(
        ([name, value]) =>
          !/^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/.test(name) ||
          ['authorization', 'cookie', 'proxy-authorization'].includes(name.toLowerCase()) ||
          typeof value !== 'string' ||
          /[\r\n]/.test(value),
      )
    )
      return null;
    return {
      assetId: ticket.assetId,
      url: ticket.url,
      method: 'PUT',
      headers: Object.fromEntries(
        Object.entries(headers).filter(
          ([name]) => !['host', 'content-length'].includes(name.toLowerCase()),
        ),
      ) as Record<string, string>,
    };
  } catch {
    return null;
  }
}

export function checkedUpload(raw: unknown, assetId: string): LibraryUpload | null {
  const media = record(raw);
  if (
    !isUuid(assetId) ||
    media?.id !== assetId ||
    typeof media.kind !== 'string' ||
    !['IMAGE', 'GIF', 'VIDEO'].includes(media.kind) ||
    typeof media.status !== 'string' ||
    !['PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'].includes(media.status)
  )
    return null;
  return { assetId, status: media.status as UploadStatus };
}
