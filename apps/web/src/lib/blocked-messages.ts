import type { MessageView } from './types';

/**
 * Whether a message renders collapsed as "Message from an account you blocked".
 *
 * Only a group message from somebody the viewer blocked (`fromBlockedAccount`, set by the server one way only).
 * Never the viewer's own message, and never a tombstone or a system line — those carry nothing to hide.
 */
export function collapsesAsBlocked(
  message: Pick<MessageView, 'fromBlockedAccount' | 'senderId' | 'deletedForEveryone' | 'kind'>,
  viewerId: string,
): boolean {
  return (
    message.fromBlockedAccount === true &&
    message.senderId !== viewerId &&
    !message.deletedForEveryone &&
    message.kind !== 'SYSTEM'
  );
}

/**
 * The `sessionStorage` key remembering that one collapsed message was revealed.
 *
 * Session storage on purpose: "Show" lasts for this browser session (a reload keeps it), and the next session
 * starts collapsed again — the block is still in force, the reveal was a one-off.
 */
export function blockedRevealKey(messageId: string): string {
  return `nx.messages.revealedBlocked.${messageId}`;
}
