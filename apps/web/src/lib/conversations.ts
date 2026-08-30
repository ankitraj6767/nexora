import type { ConversationParticipant, ConversationView, MessageView } from './types';

/**
 * Naming and summarising conversations.
 *
 * <h2>Why a direct conversation's name is computed rather than stored</h2>
 * `ConversationView.title` is null for `DIRECT`, and that is correct rather than missing: the name of
 * a two-person conversation is "the other person", which is a different string for each of the two
 * people in it. Storing one would mean storing the wrong one for somebody. So the label is derived
 * here, from the viewer's perspective, and this is the only place that logic lives — a second copy in
 * a component is how the inbox and the conversation header come to disagree about who you are talking
 * to.
 *
 * <h2>The caller is always in `participants`</h2>
 * Which is what makes "the others" cheap to compute without a second call. It also means a
 * conversation with yourself — the server permits a direct conversation only between two distinct
 * accounts, but a group whose members have all left is reachable — degrades to a defined label rather
 * than an empty string.
 */

/** Participants other than the viewer, in the order the server returned them. */
export function otherParticipants(
  conversation: ConversationView,
  viewerId: string,
): ConversationParticipant[] {
  return conversation.participants.filter((participant) => participant.userId !== viewerId);
}

/**
 * The name of one participant.
 *
 * Falls back to the handle, then to "Someone who left". Never to the raw user id: a UUID on screen
 * reads as a bug and republishes an identifier for no benefit. The final fallback is worded for the
 * case that actually produces it — the server nulls `handle` and `displayName` when the account
 * directory has no row, which happens for a deleted account whose messages still need attribution.
 */
export function participantName(participant: ConversationParticipant): string {
  return (
    participant.displayName ?? (participant.handle ? `@${participant.handle}` : 'Someone who left')
  );
}

/**
 * The label for a conversation, from one viewer's point of view.
 *
 * A group uses its stored title. A direct conversation uses the other person's name. A group whose
 * title is somehow absent falls back to naming its members, which is more useful than "Group".
 *
 * The `+N` form is capped by the server rather than by us: `participants` is truncated to 16 with no
 * total, so this can say "and 14 others" but never "and 200 others". That is a real limitation and
 * the wording stays accurate within it — it counts what was returned, and does not imply it counted
 * everybody.
 */
export function conversationTitle(conversation: ConversationView, viewerId: string): string {
  if (conversation.title) {
    return conversation.title;
  }

  // Destructured rather than indexed. `noUncheckedIndexedAccess` is on, and it is right to be: the
  // length checks below prove these are present to a reader but not to the compiler, and the honest way
  // to bridge that is a binding the compiler can narrow — not a non-null assertion that would also
  // silence a genuine mistake if these lines were ever reordered.
  const [first, second, ...rest] = otherParticipants(conversation, viewerId);

  if (!first) {
    // Every other member has left, or the server returned only the caller. Not an error state.
    return conversation.type === 'GROUP' ? 'Empty group' : 'Just you';
  }
  if (!second) {
    return participantName(first);
  }
  if (rest.length === 0) {
    return `${participantName(first)} and ${participantName(second)}`;
  }
  // `second` plus everybody after it, so the count matches what is not named.
  return `${participantName(first)} and ${rest.length + 1} others`;
}

/**
 * A one-line preview of the newest message, for an inbox row.
 *
 * Every branch here is a case that renders wrongly if it is not handled explicitly:
 *
 *   - no messages at all is a real state, reached by opening a conversation and not sending;
 *   - an unsend is a tombstone the reader is entitled to see, so it says so rather than showing an
 *     empty row that looks like a rendering fault;
 *   - a media-only message has no body at all, so a naive `body ?? ''` would render a blank line
 *     where the whole content of the message is the attachment.
 *
 * Bodies are truncated by CSS rather than here, so the full text stays available to a screen reader
 * and to a `title` attribute.
 */
export function messagePreview(message: MessageView | undefined): string {
  if (!message) {
    return 'No messages yet';
  }
  if (message.deletedForEveryone) {
    return 'This message was unsent';
  }
  if (message.body) {
    return message.body;
  }

  switch (message.kind) {
    case 'IMAGE':
      return 'Photo';
    case 'VIDEO':
      return 'Video';
    case 'AUDIO':
      return 'Voice note';
    case 'DOCUMENT':
      return 'Document';
    case 'GIF':
      return 'GIF';
    case 'STICKER':
      return 'Sticker';
    case 'STORY_REPLY':
      return 'Replied to a story';
    default:
      // A SYSTEM message with no body, or a kind added to the server after this client shipped.
      // A neutral word beats an empty row and beats guessing.
      return 'Message';
  }
}

/**
 * The unread badge text, honouring the server's cap.
 *
 * Returns undefined rather than "0" when there is nothing unread, so callers render no badge at all
 * instead of a zero that draws the eye to the absence of news.
 */
export function unreadBadge(conversation: ConversationView): string | undefined {
  if (conversation.unreadCount <= 0) {
    return undefined;
  }
  return conversation.unreadCapped ? '99+' : String(conversation.unreadCount);
}

/**
 * Whether a row belongs on the requests screen rather than the inbox.
 *
 * Only an **incoming** pending request is filtered out. An outgoing one renders as an ordinary
 * conversation, and that asymmetry is the privacy rule rather than an inconsistency: the sender must
 * not be able to tell that their message went to a request queue instead of an inbox, because a
 * sender who can tell will try another way in.
 */
export function isIncomingRequest(conversation: ConversationView): boolean {
  return conversation.request?.incoming === true && conversation.request.state === 'PENDING';
}
