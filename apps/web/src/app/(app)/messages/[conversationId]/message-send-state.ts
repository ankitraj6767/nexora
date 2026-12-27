import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import type { MessageView } from '@/lib/types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ownMessageKinds: ReadonlySet<string> = new Set([
  'TEXT',
  'IMAGE',
  'VIDEO',
  'AUDIO',
  'DOCUMENT',
  'GIF',
  'STICKER',
  'STORY_REPLY',
]);
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
export type OwnMessageState =
  | { kind: 'sent' }
  | { kind: 'read' }
  | { kind: 'read-by'; count: number };

/**
 * A real current own history row confirms server acceptance, not a recipient's admission or
 * device delivery. Only the server's reciprocal authorized readBy projection can indicate reads.
 * A missing, empty or malformed read list never explains why it is absent.
 */
export function ownMessageState(
  message: MessageView,
  viewerId: string,
  isGroup: boolean,
): OwnMessageState | null {
  if (
    !uuid(viewerId) ||
    !uuid(message.id) ||
    !uuid(message.conversationId) ||
    message.senderId !== viewerId ||
    !ownMessageKinds.has(message.kind) ||
    message.deletedForEveryone !== false ||
    message.pendingReview !== false ||
    !canonicalInboxBefore(message.sentAt)
  )
    return null;

  if (!Array.isArray(message.readBy) || !message.readBy.every(uuid)) return { kind: 'sent' };
  const readers = new Set(message.readBy.map((id) => id.toLowerCase()));
  readers.delete(viewerId.toLowerCase());
  if (readers.size === 0) return { kind: 'sent' };
  if (isGroup) return { kind: 'read-by', count: readers.size };
  return readers.size === 1 ? { kind: 'read' } : { kind: 'sent' };
}
