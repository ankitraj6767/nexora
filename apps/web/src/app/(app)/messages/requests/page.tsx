import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ConversationView, ProfileView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { conversationTitle, messagePreview, otherParticipants } from '@/lib/conversations';
import { Avatar } from '../../Avatar';
import { RequestRowActions } from './RequestRowActions';

export const metadata: Metadata = {
  title: 'Message requests',
};

/**
 * First contact from people the viewer has no connection to.
 *
 * <h2>What this queue is for</h2>
 * A stranger's first message is stored and **not delivered**: it raises no notification, no badge and no
 * realtime frame. It waits here until the recipient decides. That is the single most important
 * anti-harassment control in messaging, because it means an account can be reached by anybody without
 * anybody being able to force their words in front of them.
 *
 * <h2>The preview is shown, and that is the point</h2>
 * Hiding the message behind "accept to read" would make the decision impossible: the only useful basis
 * for deciding whether to hear from somebody is what they said. So the text is readable here while the
 * *reply* is withheld — replying is what accepting means.
 *
 * <h2>This list has no pagination</h2>
 * `GET /message-requests` takes no query parameters at all. That is the server's shape, not an omission
 * here, and it is defensible while a pending queue is small; if it ever is not, the fix is a cursor on
 * the endpoint rather than a client-side slice that would hide requests without saying so.
 */
export default async function MessageRequestsPage() {
  const [requests, me] = await Promise.all([
    api<ConversationView[]>('/api/v1/message-requests'),
    api<ProfileView>('/api/v1/users/me'),
  ]);

  const viewerId = me.userId ?? '';

  return (
    <section aria-labelledby="requests-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/messages" aria-label="Back to messages" className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="requests-heading" className="text-xl font-bold text-text">
          Message requests
        </h1>
      </div>

      <p className="text-xs text-text-muted">
        These people aren’t in your connections. They can’t tell whether you’ve seen their message,
        and they won’t be told if you decline.
      </p>

      {requests.length === 0 ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">No message requests.</p>
          <p className="mt-4 text-xs text-text-muted">
            When somebody you don’t know messages you, it waits here instead of interrupting you.
          </p>
        </div>
      ) : (
        <ul className="nx-card divide-y divide-border">
          {requests.map((conversation) => {
            const name = conversationTitle(conversation, viewerId);
            const sender = otherParticipants(conversation, viewerId)[0];
            const preview = messagePreview(conversation.lastMessage);
            const timestamp = conversation.lastMessageAt ?? conversation.createdAt;

            return (
              <li key={conversation.id} className="space-y-8 p-12">
                <div className="flex items-start gap-12">
                  <Avatar displayName={name} size="md" />

                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-8">
                      {/*
                        Linked to the profile so the decision can be an informed one. A stranger's
                        profile is exactly what somebody wants before deciding, and it is public
                        information — the link grants nothing the request itself did not.
                      */}
                      {sender?.handle ? (
                        <Link
                          href={`/u/${sender.handle}`}
                          className="nx-focusable truncate rounded-sm text-sm font-semibold text-text hover:underline"
                        >
                          {name}
                        </Link>
                      ) : (
                        <span className="truncate text-sm font-semibold text-text">{name}</span>
                      )}
                      <time
                        dateTime={timestamp}
                        title={absoluteTime(timestamp)}
                        className="ms-auto shrink-0 text-xs text-text-subtle"
                      >
                        {relativeTime(timestamp)}
                      </time>
                    </div>

                    {sender?.handle ? (
                      <p className="truncate text-xs text-text-muted">@{sender.handle}</p>
                    ) : null}

                    {/*
                      `line-clamp-4` rather than a hard truncation: enough to judge intent, and the full
                      text is one click away in the conversation. Rendered as text, never as markup.
                    */}
                    <p className="mt-6 line-clamp-4 whitespace-pre-wrap break-words text-sm text-text">
                      {preview}
                    </p>
                  </div>
                </div>

                {/* Indented to line up with the text column, past the 40px avatar and its 12px gap. */}
                <div className="flex flex-wrap items-center gap-8 ps-48">
                  <Link
                    href={`/messages/${conversation.id}`}
                    className="nx-btn-ghost px-12 text-xs"
                  >
                    Open
                  </Link>
                  {conversation.request ? (
                    <RequestRowActions
                      requestId={conversation.request.requestId}
                      conversationId={conversation.id}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
