import Link from 'next/link';
import type { MessageView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { MessageActions } from './MessageActions';

/**
 * One message.
 *
 * <h2>The tombstone is rendered, not skipped</h2>
 * An unsent message comes back in the array with `deletedForEveryone: true`, no body, no sender name,
 * no media and no reactions. It has to be drawn rather than filtered out: dropping it would silently
 * close the gap, so a reader would have no way to learn that something was removed from a conversation
 * they were part of. "This message was unsent" is the honest rendering, and it is also the one that
 * keeps page sizes meaningful — the row still counts toward the page.
 *
 * A message the viewer hid for themselves is the opposite case and needs no handling at all: those are
 * absent from the array entirely, because it was their own copy they discarded.
 *
 * <h2>Why there is no delivery tick</h2>
 * The API exposes read receipts and nothing else. Whether a message reached somebody's device is not
 * something the other side is told, so there is no "delivered" state available to render and inventing
 * a single grey tick would be describing information this client does not have. `readBy` is empty when
 * the viewer has their own receipts switched off, which is reciprocal by design — and there is nothing
 * to say to the user about that empty array either, so nothing is said.
 *
 * <h2>No lock icon, anywhere</h2>
 * Messages are encrypted in transit and at rest, and that is not end-to-end encryption. Every class in
 * the messaging module carries this instruction and it belongs here too, because this is the component
 * where a padlock would be tempting. A padlock next to a message is a specific promise about who can
 * read it, and making that promise falsely is worse than making no promise.
 */
export function MessageBubble({
  message,
  viewerId,
  isGroup,
  showSender,
  canModerate,
}: {
  message: MessageView;
  viewerId: string;
  isGroup: boolean;
  showSender: boolean;
  /** True when the viewer is a group admin. Does not grant deleting other people's messages. */
  canModerate: boolean;
}) {
  const isOwn = message.senderId === viewerId;

  if (message.deletedForEveryone) {
    return (
      <div className={`flex ${isOwn ? 'justify-end' : 'justify-start'}`}>
        <p className="max-w-message rounded-lg border border-dashed border-border px-12 py-8 text-xs italic text-text-subtle">
          This message was unsent
          <span aria-hidden="true"> · </span>
          <time dateTime={message.sentAt} title={absoluteTime(message.sentAt)}>
            {relativeTime(message.sentAt)}
          </time>
        </p>
      </div>
    );
  }

  /*
   * A SYSTEM message is about the conversation rather than from a person — somebody joined, the group
   * was renamed. Centred and unattributed, because rendering it as a bubble from whoever triggered it
   * would read as though they said it out loud.
   */
  if (message.kind === 'SYSTEM') {
    return (
      <p className="px-12 py-4 text-center text-xs text-text-subtle">
        {message.body ?? 'This conversation was updated'}
      </p>
    );
  }

  const senderName = message.senderDisplayName ?? message.senderHandle ?? 'Someone who left';

  return (
    <div className={`group flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
      {showSender && !isOwn ? (
        <p className="mb-2 px-12 text-2xs font-semibold text-text-muted">
          {message.senderHandle ? (
            <Link
              href={`/u/${message.senderHandle}`}
              className="nx-focusable rounded-sm hover:underline"
            >
              {senderName}
            </Link>
          ) : (
            // No handle means no profile to link to. A link built from the raw id would 404 and would
            // also put an identifier in the URL bar for no benefit.
            senderName
          )}
        </p>
      ) : null}

      <div
        className={`max-w-message rounded-lg px-12 py-8 ${
          isOwn ? 'bg-accent text-text-on-accent' : 'border border-border bg-surface text-text'
        }`}
      >
        {/*
          A quoted message, one level deep. The server tombstones the preview if the quoted message was
          itself unsent, so an unsend cannot be read back out of a quote of it — which is why this
          renders `replyPreview.body` without a second check of its own.
        */}
        {message.replyPreview ? (
          <div
            className={`mb-6 border-l-2 pl-8 text-xs ${
              isOwn
                ? 'border-text-on-accent/40 text-text-on-accent/80'
                : 'border-border text-text-muted'
            }`}
          >
            <span className="block font-semibold">
              {message.replyPreview.senderDisplayName ??
                message.replyPreview.senderHandle ??
                'Someone'}
            </span>
            <span className="line-clamp-2">
              {message.replyPreview.deletedForEveryone
                ? 'This message was unsent'
                : (message.replyPreview.body ?? 'Attachment')}
            </span>
          </div>
        ) : null}

        {/*
          `whitespace-pre-wrap` so line breaks the sender typed survive, and `break-words` so a long
          unbroken string — a URL, or a wall of one character — wraps instead of forcing the bubble
          wider than the column.

          Rendered as text, never as markup. The body is user input and the server does not sanitise it
          into HTML, so interpolating it as HTML anywhere would be a stored-XSS vector on the single
          highest-traffic string in the product.
        */}
        {message.body ? (
          <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
        ) : null}

        {/*
          Attachments are acknowledged, not rendered. There is no upload path in this composer and no
          avatar/message rendition endpoint wired here, so an <img> would point at nothing. Saying "1
          attachment" is honest; a broken image frame is not, and a silently empty bubble is worse than
          both because it reads as a bug.
        */}
        {message.media.length > 0 ? (
          <p className={`text-xs italic ${isOwn ? 'text-text-on-accent/80' : 'text-text-muted'}`}>
            {message.media.length === 1 ? '1 attachment' : `${message.media.length} attachments`}
            <span aria-hidden="true"> · </span>
            not shown here yet
          </p>
        ) : null}
      </div>

      <div className="mt-2 flex items-center gap-6 px-12">
        <time
          dateTime={message.sentAt}
          title={absoluteTime(message.sentAt)}
          className="text-2xs text-text-subtle"
        >
          {relativeTime(message.sentAt)}
        </time>

        {/*
          The edit marker is not optional. An edit a reader cannot see is indistinguishable from being
          gaslit, which is why the server sets the flag on every subsequent read rather than only on the
          response to the edit.
        */}
        {message.editedFlag ? (
          <span className="text-2xs text-text-subtle">
            <span aria-hidden="true">· </span>edited
          </span>
        ) : null}

        {message.reactionCount > 0 ? (
          <span className="text-2xs text-text-subtle">
            <span aria-hidden="true">· </span>
            {message.reactionCount} {message.reactionCount === 1 ? 'reaction' : 'reactions'}
          </span>
        ) : null}

        {/*
          Read state, own messages only, and only when there is something to report. In a group this is
          a count rather than a list of names: sixteen names under every message is unreadable, and the
          server caps the participant list anyway so a complete list is not always available.
        */}
        {isOwn && message.readBy.length > 0 ? (
          <span className="text-2xs text-text-subtle">
            <span aria-hidden="true">· </span>
            {isGroup ? `read by ${message.readBy.length}` : 'read'}
          </span>
        ) : null}

        <MessageActions
          conversationId={message.conversationId}
          messageId={message.id}
          isOwn={isOwn}
          body={message.body ?? ''}
          canModerate={canModerate}
        />
      </div>
    </div>
  );
}
