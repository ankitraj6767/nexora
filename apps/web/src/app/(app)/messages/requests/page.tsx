import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ConversationView, ProfileView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { conversationTitle, messagePreview, otherParticipants } from '@/lib/conversations';
import { Avatar } from '../../Avatar';
import { getT } from '@/i18n/server';
import { RequestBulkTray } from './RequestBulkTray';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messages.requestsTitle') };
}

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
  const t = await getT();
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const requestCounts = new Map<string, number>();
  const conversationCounts = new Map<string, number>();
  for (const conversation of requests) {
    if (typeof conversation.id === 'string') {
      const id = conversation.id.toLowerCase();
      conversationCounts.set(id, (conversationCounts.get(id) ?? 0) + 1);
    }
    const requestId = conversation.request?.requestId;
    if (typeof requestId === 'string') {
      const id = requestId.toLowerCase();
      requestCounts.set(id, (requestCounts.get(id) ?? 0) + 1);
    }
  }

  return (
    <section aria-labelledby="requests-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/messages" aria-label={t('messages.backToInbox')} className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="requests-heading" className="text-xl font-bold text-text">
          {t('messages.requestsTitle')}
        </h1>
      </div>

      <p className="text-xs text-text-muted">{t('messages.requestsLead')}</p>

      {requests.length === 0 ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">{t('messages.requestsEmpty')}</p>
          <p className="mt-4 text-xs text-text-muted">{t('messages.requestsEmptyHint')}</p>
        </div>
      ) : (
        <RequestBulkTray
          owner={viewerId}
          rows={requests.map((conversation) => {
            const name = conversationTitle(conversation, viewerId);
            const sender = otherParticipants(conversation, viewerId)[0];
            const preview = messagePreview(conversation.lastMessage);
            const timestamp = conversation.lastMessageAt ?? conversation.createdAt;

            const requestId = conversation.request?.requestId;
            const selectable =
              uuid.test(viewerId) &&
              typeof conversation.id === 'string' &&
              uuid.test(conversation.id) &&
              typeof requestId === 'string' &&
              uuid.test(requestId) &&
              conversation.type === 'DIRECT' &&
              conversation.request?.incoming === true &&
              conversation.request.state === 'PENDING' &&
              requestCounts.get(requestId.toLowerCase()) === 1 &&
              conversationCounts.get(conversation.id.toLowerCase()) === 1;
            return {
              conversationId: conversation.id,
              requestId,
              selectable,
              label: sender?.handle ? `${name} (@${sender.handle})` : name,
              content: (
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
              ),
              open: (
                <Link href={`/messages/${conversation.id}`} className="nx-btn-ghost px-12 text-xs">
                  {t('messages.open')}
                </Link>
              ),
            };
          })}
        />
      )}
    </section>
  );
}
