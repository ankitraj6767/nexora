import type { MessageView } from '@/lib/types';
import type { MessageSendOptions } from '../messaging-actions';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type ConfirmedOwnText = {
  id: string;
  conversationId: string;
  senderId: string;
  clientId: string;
  body: string;
  sentAt: string;
};
export type LocalConfirmedText = { receipt: ConfirmedOwnText; base: string };

/** A text-only own receipt, not an optimistic bubble. Do not copy another participant's data,
 * read receipts, reply previews, hidden/unsent messages, or signed media URLs into the overlay.
 */
export function exactConfirmedText(
  message: MessageView | null | undefined,
  conversationId: string,
  body: string,
  options: MessageSendOptions,
): ConfirmedOwnText | null {
  if (
    !message ||
    !UUID.test(message.id) ||
    !UUID.test(conversationId) ||
    !UUID.test(options.expectedViewerId) ||
    !UUID.test(options.clientId) ||
    message.conversationId !== conversationId ||
    message.senderId !== options.expectedViewerId ||
    message.clientId !== options.clientId ||
    message.kind !== 'TEXT' ||
    message.body !== body.trim() ||
    !message.body ||
    message.deletedForEveryone !== false ||
    message.editedFlag !== false ||
    message.pendingReview !== false ||
    message.replyToMessageId != null ||
    options.replyToMessageId !== undefined ||
    options.mediaAssetId !== undefined ||
    (options.mediaAssetIds?.length ?? 0) !== 0 ||
    !Array.isArray(message.media) ||
    message.media.length !== 0 ||
    typeof message.sentAt !== 'string' ||
    !Number.isFinite(Date.parse(message.sentAt))
  )
    return null;
  return {
    id: message.id,
    conversationId,
    senderId: message.senderId,
    clientId: message.clientId,
    body: message.body,
    sentAt: message.sentAt,
  };
}

/** An authoritative own/other history projection change retires this temporary receipt, even if
 * the row is absent. In particular a tombstone with the same id is authoritative, not a duplicate.
 */
export function visibleConfirmedTexts(
  entries: LocalConfirmedText[],
  scope: {
    ownerCurrent: boolean;
    enabled: boolean;
    conversationId: string;
    viewerId: string;
    source: string;
    sourceIds: readonly string[];
  },
): LocalConfirmedText[] {
  if (!scope.enabled || !scope.ownerCurrent) return [];
  return entries.filter(
    ({ receipt, base }) =>
      base === scope.source &&
      receipt.conversationId === scope.conversationId &&
      receipt.senderId === scope.viewerId &&
      !scope.sourceIds.includes(receipt.id),
  );
}
