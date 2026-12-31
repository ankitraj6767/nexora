'use client';

import { useId, useMemo, useState } from 'react';
import type { ConversationView } from '@/lib/types';
import { conversationTitle } from '@/lib/conversations';
import { useT } from '@/i18n/client';
import { ConversationRow } from './ConversationRow';

/**
 * The inbox rows, with a filter box.
 *
 * <h2>A filter, not a search</h2>
 * This narrows the conversations already on this page by name — the conversation's title, or its members'
 * names and handles — entirely in the browser. It does not look inside messages and it does not reach older
 * pages, and the placeholder and empty state say "filter" for exactly that reason. Searching message text is a
 * separate screen, `/messages/search`, backed by `GET /api/v1/messages/search`; the header links to it.
 *
 * Matching is case- and accent-insensitive (`localeCompare` base sensitivity is not usable for substring
 * matching, so both sides are NFD-normalised with combining marks stripped), so "jose" finds "José".
 */
function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
}

export function InboxList({
  conversations,
  viewerId,
  inboxBefore,
  inboxCursor,
  unreadOnly = false,
}: {
  conversations: ConversationView[];
  viewerId: string;
  inboxBefore?: string;
  inboxCursor?: string;
  unreadOnly?: boolean;
}) {
  const t = useT();
  const inputId = useId();
  const statusId = useId();
  const [query, setQuery] = useState('');

  const indexed = useMemo(
    () =>
      conversations.map((conversation) => ({
        conversation,
        haystack: fold(
          [
            conversationTitle(conversation, viewerId),
            conversation.title ?? '',
            ...conversation.participants.flatMap((participant) => [
              participant.displayName ?? '',
              participant.handle ?? '',
            ]),
          ].join(' '),
        ),
      })),
    [conversations, viewerId],
  );

  const needle = fold(query.trim());
  const visible =
    needle === ''
      ? conversations
      : indexed.filter((row) => row.haystack.includes(needle)).map((row) => row.conversation);

  return (
    <div className="space-y-8">
      <div>
        <label htmlFor={inputId} className="sr-only">
          {t('messages.filter')}
        </label>
        <input
          id={inputId}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('messages.filterPlaceholder')}
          aria-describedby={statusId}
          autoComplete="off"
          className="nx-input"
        />
        <p id={statusId} className="sr-only" aria-live="polite">
          {needle === '' ? '' : t('messages.filterCount', { count: visible.length })}
        </p>
      </div>

      {visible.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t(unreadOnly ? 'messages.inboxUnreadFilterEmpty' : 'messages.filterEmpty', {
            query: query.trim(),
          })}
        </p>
      ) : (
        <ul className="nx-card divide-y divide-border">
          {visible.map((conversation) => (
            <li key={conversation.id}>
              <ConversationRow
                conversation={conversation}
                viewerId={viewerId}
                inboxBefore={inboxBefore}
                inboxCursor={inboxCursor}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
