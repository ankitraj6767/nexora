import type { ConversationView, MediaView, MessageView } from '@/lib/types';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function exactGalleryId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

export function canViewGroupGallery(view: ConversationView, id: string, viewerId: string): boolean {
  return (
    exactGalleryId(id) &&
    exactGalleryId(viewerId) &&
    view?.id === id &&
    view.type === 'GROUP' &&
    view.request == null &&
    Array.isArray(view.participants) &&
    !view.participants.some(
      (participant) => participant.userId === viewerId && participant.left !== false,
    )
  );
}

export function validGalleryCursor(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function galleryHref(id: string, cursor?: string): string {
  const path = `/messages/${id}/details/media`;
  return cursor === undefined ? path : `${path}?${new URLSearchParams({ cursor })}`;
}

type GalleryRow = Pick<
  MessageView,
  | 'id'
  | 'conversationId'
  | 'senderId'
  | 'kind'
  | 'deletedForEveryone'
  | 'fromBlockedAccount'
  | 'sentAt'
> & { attachments: MediaView[] };
type GalleryPage = { items: GalleryRow[]; nextCursor: string | null };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The actual native attachments list is ordered; legacy media is only the first asset. */
export function galleryPage(
  value: unknown,
  conversationId: string,
  cursor?: string,
): GalleryPage | null {
  if (
    !object(value) ||
    !Array.isArray(value.items) ||
    value.items.length > 30 ||
    value.totalCount !== null ||
    value.empty !== (value.items.length === 0) ||
    !(
      value.nextCursor === null ||
      (validGalleryCursor(value.nextCursor) && value.nextCursor !== cursor)
    )
  )
    return null;
  const ids = new Set<string>();
  const items: GalleryRow[] = [];
  for (const message of value.items) {
    if (
      !object(message) ||
      !exactGalleryId(message.id) ||
      ids.has(message.id) ||
      message.conversationId !== conversationId ||
      !exactGalleryId(message.senderId) ||
      message.deletedForEveryone !== false ||
      typeof message.fromBlockedAccount !== 'boolean' ||
      typeof message.kind !== 'string' ||
      message.kind === 'SYSTEM' ||
      typeof message.sentAt !== 'string' ||
      !Number.isFinite(Date.parse(message.sentAt)) ||
      !Array.isArray(message.attachments) ||
      message.attachments.length < 1 ||
      message.attachments.length > 10 ||
      !message.attachments.every(
        (attachment: unknown) =>
          object(attachment) &&
          exactGalleryId(attachment.id) &&
          typeof attachment.kind === 'string' &&
          typeof attachment.status === 'string',
      )
    )
      return null;
    ids.add(message.id);
    items.push(message as GalleryRow);
  }
  return { items, nextCursor: value.nextCursor };
}
