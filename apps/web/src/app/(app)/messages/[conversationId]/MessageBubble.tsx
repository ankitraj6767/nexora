import type { ReasonOption } from '@/lib/types';
import Link from 'next/link';
import type { MessageView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { MessageActions } from './MessageActions';
import { MessageReactions } from './MessageReactions';
import { getFormatLocale, getT } from '@/i18n/server';
import { MessageMedia } from './MessageMedia';
import { BlockedMessageGate } from './BlockedMessageGate';
import { collapsesAsBlocked } from '@/lib/blocked-messages';
import { ownMessageState } from './message-send-state';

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
 * the viewer has their own receipts switched off, which is reciprocal by design. A current own row
 * confirms server acceptance only; an empty readBy array says nothing about recipient admission.
 *
 * <h2>No lock icon, anywhere</h2>
 * Messages are encrypted in transit and at rest, and that is not end-to-end encryption. Every class in
 * the messaging module carries this instruction and it belongs here too, because this is the component
 * where a padlock would be tempting. A padlock next to a message is a specific promise about who can
 * read it, and making that promise falsely is worse than making no promise.
 */
export async function MessageBubble({
  message,
  viewerId,
  reportOptions = [],
  isGroup,
  showSender,
  canModerate,
}: {
  message: MessageView;
  viewerId: string;
  reportOptions?: ReasonOption[];
  isGroup: boolean;
  showSender: boolean;
  /** True when the viewer is a group admin. Does not grant deleting other people's messages. */
  canModerate: boolean;
}) {
  const [t, formatLocale] = await Promise.all([getT(), getFormatLocale()]);
  const isOwn = message.senderId === viewerId;
  const sendState = ownMessageState(message, viewerId, isGroup);

  if (message.deletedForEveryone) {
    return (
      <div className={`flex ${isOwn ? 'justify-end' : 'justify-start'}`}>
        <p className="max-w-message rounded-lg border border-dashed border-border px-12 py-8 text-xs italic text-text-subtle">
          {t('messages.unsent')}
          <span aria-hidden="true"> · </span>
          <time dateTime={message.sentAt} title={absoluteTime(message.sentAt, formatLocale)}>
            {relativeTime(message.sentAt, formatLocale)}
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
        {message.body ?? t('messages.systemUpdated')}
      </p>
    );
  }

  const senderName =
    message.senderDisplayName ?? message.senderHandle ?? t('messages.someoneWhoLeft');

  /*
   * A group message from somebody the viewer blocked arrives with its body (PRIVACY_MODEL.md §4.1: viewable on
   * request) and renders collapsed until "Show". The gate renders none of the bubble below — so no reply,
   * reaction or other action — until revealed, and the reveal lasts for this session only.
   */
  if (collapsesAsBlocked(message, viewerId)) {
    return (
      <BlockedMessageGate messageId={message.id} isOwn={isOwn}>
        {bubble()}
      </BlockedMessageGate>
    );
  }
  return bubble();

  function bubble() {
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
              className={`mb-6 border-s-2 ps-8 text-xs ${
                isOwn
                  ? 'border-text-on-accent/40 text-text-on-accent/80'
                  : 'border-border text-text-muted'
              }`}
            >
              <span className="block font-semibold">
                {message.replyPreview.senderDisplayName ??
                  message.replyPreview.senderHandle ??
                  t('common.someone')}
              </span>
              <span className="line-clamp-2">
                {message.replyPreview.deletedForEveryone
                  ? t('messages.unsent')
                  : (message.replyPreview.body ?? t('messages.attachment'))}
              </span>
            </div>
          ) : null}

          {/*
          A reply to a story (POST /stories/{id}/replies). Only the story's id travels with the message, so the
          link opens it through the story gate: the author can always watch their own, and anybody else gets an
          honest "no longer available" once it has expired.
        */}
          {message.kind === 'STORY_REPLY' ? (
            <p
              className={`mb-6 border-s-2 ps-8 text-xs ${
                isOwn
                  ? 'border-text-on-accent/40 text-text-on-accent/80'
                  : 'border-border text-text-muted'
              }`}
            >
              {message.storyId ? (
                <Link
                  href={`/stories/view/${encodeURIComponent(message.storyId)}`}
                  className="nx-focusable rounded-sm underline-offset-2 hover:underline"
                >
                  {isOwn ? t('messages.youRepliedToStory') : t('messages.repliedToYourStory')}
                </Link>
              ) : isOwn ? (
                t('messages.youRepliedToStory')
              ) : (
                t('messages.repliedToYourStory')
              )}
            </p>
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
          Photos render through the same component as post photos — including the shared Lightbox — and a
          voice note through a native audio player: signed rendition URLs from the conversation read, a
          processing state while the worker runs, and an explicit "couldn't be shown" rather than a broken
          frame. The URL expires in minutes, which suits a thread re-read per visit.
        */}
          {message.media.length > 0 ? <MessageMedia media={message.media} own={isOwn} /> : null}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-6 px-12">
          <time
            dateTime={message.sentAt}
            title={absoluteTime(message.sentAt, formatLocale)}
            className="text-2xs text-text-subtle"
          >
            {relativeTime(message.sentAt, formatLocale)}
          </time>

          {/*
          The edit marker is not optional. An edit a reader cannot see is indistinguishable from being
          gaslit, which is why the server sets the flag on every subsequent read rather than only on the
          response to the edit.
        */}
          {message.editedFlag ? (
            <span className="text-2xs text-text-subtle">
              <span aria-hidden="true">· </span>
              {t('post.edited')}
            </span>
          ) : null}

          <MessageReactions
            key={'reaction:' + viewerId + ':' + message.id}
            viewerId={viewerId}
            conversationId={message.conversationId}
            messageId={message.id}
            count={message.reactionCount}
            own={message.ownReaction}
            isOwnMessage={isOwn}
          />

          {/* A persisted own row confirms Sent, not Delivered. Current native read receipts
              may replace that label; missing receipts carry no inference about the recipient. */}
          {sendState ? (
            <span
              data-message-send-state={sendState.kind}
              title={sendState.kind === 'sent' ? t('messages.sentStatusHint') : undefined}
              className="text-2xs text-text-subtle"
            >
              <span aria-hidden="true">· </span>
              {sendState.kind === 'read-by'
                ? t('messages.readBy', { count: sendState.count })
                : sendState.kind === 'read'
                  ? t('messages.read')
                  : t('messages.sentStatus')}
            </span>
          ) : null}

          <MessageActions
            key={'actions:' + viewerId + ':' + message.id}
            viewerId={viewerId}
            conversationId={message.conversationId}
            messageId={message.id}
            isOwn={isOwn}
            reportOptions={reportOptions}
            body={message.body ?? ''}
            canModerate={canModerate}
          />
        </div>
      </div>
    );
  }
}
