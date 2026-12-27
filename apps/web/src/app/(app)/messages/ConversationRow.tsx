'use client';

import Link from 'next/link';
import { useId } from 'react';
import type { ConversationView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { conversationTitle, messagePreview, unreadBadge } from '@/lib/conversations';
import { conversationFromInboxHref } from '@/lib/inbox-navigation';
import { useLocale } from '@/i18n/client';
import { Avatar } from '../Avatar';

/**
 * One row in the inbox.
 *
 * <h2>Unread is conveyed twice, on purpose</h2>
 * Weight plus a badge, not colour alone. An unread conversation rendered only in a brighter colour is
 * invisible to a reader who cannot distinguish it, which is a WCAG 1.4.1 failure on the single most
 * important piece of state in the whole screen. The badge carries the count and the row's accessible
 * name says "unread", so the state survives both a monochrome display and a screen reader.
 *
 * <h2>What the timestamp means</h2>
 * `lastMessageAt`, not `createdAt` — the inbox is ordered by activity, so showing when the conversation
 * was created would be a number that disagrees with the sort order in front of it. A conversation with
 * no messages has no `lastMessageAt` at all, and falls back to its creation time with no timestamp
 * pretending there was activity.
 */
export function ConversationRow({
  conversation,
  viewerId,
  inboxBefore,
  inboxCursor,
  documentNavigation = false,
}: {
  conversation: ConversationView;
  viewerId: string;
  inboxBefore?: string;
  inboxCursor?: string;
  documentNavigation?: boolean;
}) {
  const { t, formatLocale } = useLocale();
  const previewId = useId();
  const title = conversationTitle(conversation, viewerId);
  const preview = messagePreview(conversation.lastMessage);
  const badge = unreadBadge(conversation);
  const timestamp = conversation.lastMessageAt ?? conversation.createdAt;

  /*
   * Whether the newest message is the viewer's own, so the preview can be prefixed with "You: ".
   *
   * Worth the check: without it a group preview reads as though somebody else said the thing you just
   * said, which is briefly confusing every single time you send a message.
   */
  const lastIsOwn = conversation.lastMessage?.senderId === viewerId;

  /*
   * The accessible name, assembled deliberately rather than left to the DOM order.
   *
   * Read out of the tree as-is, this row would announce the title, then the preview, then a bare
   * number, then a relative time — and the bare number is the problem, because "3" between a message
   * and a timestamp is meaningless. Spelling out "3 unread" once here is clearer than any amount of
   * per-element labelling.
   */
  const label = [
    title,
    badge ? t('messages.rowUnread', { badge }) : null,
    conversation.muted ? t('messages.rowMuted') : null,
  ]
    .filter(Boolean)
    .join(', ');

  const href = conversationFromInboxHref(conversation.id, inboxBefore, undefined, inboxCursor);
  const linkProps = {
    href,
    'aria-label': label,
    'aria-describedby': previewId,
    className:
      'nx-focusable flex items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover',
  };
  const content = (
    <>
      <Avatar displayName={title} size="md" />

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-8">
          <span
            className={`truncate text-sm ${badge ? 'font-bold text-text' : 'font-semibold text-text'}`}
          >
            {title}
          </span>

          {conversation.type === 'GROUP' ? (
            <span className="shrink-0 text-2xs uppercase tracking-wide text-text-subtle">
              {t('messages.groupTag')}
            </span>
          ) : null}

          {/*
            aria-hidden on the time because the accessible name above already carries everything this
            row needs to announce; a second reading of the timestamp is noise. The `title` attribute
            keeps the exact time available on hover for sighted users.
          */}
          <time
            dateTime={timestamp}
            title={absoluteTime(timestamp, formatLocale)}
            aria-hidden="true"
            className="ms-auto shrink-0 text-xs text-text-subtle"
          >
            {relativeTime(timestamp, formatLocale)}
          </time>
        </div>

        <div className="mt-2 flex items-center gap-8">
          {/*
            Describe the focused link with this same visible preview, including the "You" prefix
            when present. CSS clipping affects neither this description nor the tooltip.
          */}
          <p
            id={previewId}
            title={preview}
            className={`truncate text-xs ${badge ? 'font-medium text-text' : 'text-text-muted'}`}
          >
            {lastIsOwn && !conversation.lastMessage?.deletedForEveryone ? (
              <span className="text-text-subtle">{t('messages.youPrefix')}</span>
            ) : null}
            {preview}
          </p>

          {conversation.muted ? (
            <span title={t('messages.muted')} className="shrink-0 text-xs text-text-subtle">
              <span aria-hidden="true">🔇</span>
              <span className="sr-only">{t('messages.muted')}</span>
            </span>
          ) : null}

          {badge ? (
            <span
              aria-hidden="true"
              className="ms-auto shrink-0 rounded-full bg-accent px-8 py-2 text-2xs font-bold text-text-on-accent"
            >
              {badge}
            </span>
          ) : null}
        </div>
      </div>
    </>
  );
  // A signed originating page must survive a simultaneous inbox refresh without a canceled
  // Flight navigation. The ordinary link also preserves the exact opaque return position.
  return inboxCursor || documentNavigation ? (
    <a {...linkProps}>{content}</a>
  ) : (
    <Link {...linkProps} prefetch={inboxBefore ? false : undefined}>
      {content}
    </Link>
  );
}
