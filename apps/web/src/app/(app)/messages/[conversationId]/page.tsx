import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { ConversationView, ProfileView, TypingState } from '@/lib/types';
import { conversationTitle, otherParticipants, participantName } from '@/lib/conversations';
import {
  canonicalInboxBefore,
  canonicalInboxCursor,
  conversationFromInboxHref,
  inboxReturnHref,
} from '@/lib/inbox-navigation';
import {
  canSearchConversation,
  conversationSearchHref,
  messageSearchConversationId,
} from '@/lib/conversation-search';
import { getMetaConfig } from '@/lib/meta';
import { loadMessageHistory, messageHistoryHref, type HistoryPage } from '@/lib/message-history';
import { Avatar } from '../../Avatar';
import { MessageBubble } from './MessageBubble';
import { reportReasons } from '@/app/(app)/report-actions';
import { MessageComposer } from './MessageComposer';
import { ConfirmedMessageProvider, ConfirmedMessageList } from './ConfirmedMessageProjection';
import { MarkRead } from './MarkRead';
import { LiveConversation } from './LiveConversation';
import { getT } from '@/i18n/server';
import { RequestDecision } from './RequestDecision';
import { directPresenceScope } from '@/lib/direct-presence';
import { DirectPresence } from './DirectPresence';

export async function generateMetadata(): Promise<Metadata> {
  return {
    // Deliberately generic. A conversation title is the name of the person you are talking to, and
    // putting that in the document title writes it into browser history and into any screen-sharing
    // window preview. The heading on the page says who it is; the title bar does not need to.
    title: (await getT())('messages.conversationTitle'),
  };
}

const PAGE_SIZE = 30;

/**
 * One conversation.
 *
 * <h2>404 is the only refusal</h2>
 * Every conversation surface resolves membership first and answers `404` for a non-member — never
 * `403`, because confirming that a conversation exists but is not yours reveals who talks to whom. So
 * this page maps any `ApiError` with status 404 to `notFound()` and has no forbidden branch at all.
 * Adding one would be describing a state the server cannot produce.
 *
 * <h2>Ordering</h2>
 * The API returns history newest-first, because that is the order a cursor page wants. A conversation
 * reads oldest-at-the-bottom, so the array is reversed for display and the *last* element of the
 * server's array — the oldest message on the page — is the `before` cursor for older history.
 * Reversing in the component rather than in the client library keeps the cursor arithmetic next to the
 * thing it indexes.
 */
export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>;
  searchParams: Promise<{
    before?: string | string[];
    cursor?: string | string[];
    omitted?: string;
    inboxBefore?: string | string[];
    inboxCursor?: string | string[];
  }>;
}) {
  const { conversationId } = await params;
  const { before, cursor, omitted, inboxBefore, inboxCursor } = await searchParams;
  const originBefore = inboxCursor === undefined ? canonicalInboxBefore(inboxBefore) : undefined;
  const originCursor = inboxBefore === undefined ? canonicalInboxCursor(inboxCursor) : undefined;
  const t = await getT();

  let conversation: ConversationView;
  let historyPage: HistoryPage;
  let typing: TypingState;
  let me: ProfileView;

  try {
    // The conversation read is what enforces membership, so everything else is fetched alongside it
    // rather than after it: if the caller is not a member, all four fail the same way and the page
    // 404s regardless of which one the server answered first.
    [conversation, historyPage, typing, me] = await Promise.all([
      api<ConversationView>(`/api/v1/conversations/${conversationId}`),
      loadMessageHistory(conversationId, before, cursor, PAGE_SIZE),
      // Typing degrades to empty. It is the least important thing on the page and the only one that is
      // expected to be momentarily wrong, so a failure here must not cost the conversation.
      api<TypingState>(`/api/v1/conversations/${conversationId}/typing`).catch(() => ({
        userIds: [],
      })),
      api<ProfileView>('/api/v1/users/me'),
    ]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  if (!historyPage.ok) {
    return (
      <section className="space-y-16">
        <h1 className="text-xl font-bold text-text">{t('messages.conversationTitle')}</h1>
        <div role="alert" className="nx-card space-y-12 p-24 text-center">
          <p>{t('messages.invalidHistoryCursor')}</p>
          <a
            href={conversationFromInboxHref(conversation.id, originBefore, undefined, originCursor)}
            className="nx-btn-secondary"
          >
            {t('messages.backToLatest')}
          </a>
        </div>
      </section>
    );
  }
  const history = historyPage.items;
  const olderPage = historyPage.older;
  const olderPosition = historyPage.next;

  // Voice-note limits and types. Fails soft: without them the recorder is simply not offered.
  const [meta, reportOptions] = await Promise.all([getMetaConfig(), reportReasons()]);
  const viewerId = me.userId ?? '';
  const title = conversationTitle(conversation, viewerId);
  const others = otherParticipants(conversation, viewerId);

  // Oldest at the bottom, which is how a conversation reads.
  const ordered = [...history].reverse();

  // The newest message, used to mark the conversation read. Taken from the server's array before the
  // reverse, so it is the newest regardless of which end display order puts it at.
  const newest = history.at(0);

  /*
   * An incoming request that has not been accepted yet.
   *
   * The messages are readable while it is pending — the decision is "do I want to keep hearing from
   * this person", and it cannot be made without seeing what they said. What is withheld is the
   * *reply*: the composer is replaced by accept/decline, because replying is what accepting means.
   */
  const pendingIncoming =
    conversation.request?.incoming === true && conversation.request.state === 'PENDING'
      ? conversation.request
      : undefined;

  const presenceScope = directPresenceScope(conversation, viewerId, conversationId);
  const searchConversationId = messageSearchConversationId(conversation.id);

  const typingNames = typing.userIds
    .map((id) => others.find((participant) => participant.userId === id))
    .filter((participant): participant is NonNullable<typeof participant> => Boolean(participant))
    .map(participantName);

  return (
    <ConfirmedMessageProvider
      key={JSON.stringify([viewerId, conversation.id, olderPage])}
      viewerId={viewerId}
      conversationId={conversation.id}
      enabled={!olderPage && !pendingIncoming && conversation.readOnly !== true}
      source={JSON.stringify(
        history.map((message) => [message.id, message.editedFlag, message.deletedForEveryone]),
      )}
      sourceIds={history.map((message) => message.id)}
      latestSentAt={newest?.sentAt}
    >
      <section aria-labelledby="conversation-heading" className="space-y-16">
        {/*
        Marks the conversation read once, client-side after mount.

        Not done during this render, and that is a hard constraint rather than a preference: a Server
        Component may not mutate, and calling `revalidatePath` for the page currently rendering would
        loop. Doing it on mount also matches what "read" means — the messages were actually on screen.
      */}
        {newest && !pendingIncoming ? (
          <MarkRead
            key={viewerId + ':' + conversation.id}
            viewerId={viewerId}
            conversationId={conversation.id}
            throughMessageId={newest.id}
          />
        ) : null}

        {/*
        Live through the server-side realtime relay (/api/realtime), which holds the bearer token so this page's
        script never sees it; falls back to polling when the relay or gateway is unreachable.
      */}
        <LiveConversation viewerId={viewerId} conversationId={conversation.id} />

        <header className="nx-card flex items-center gap-12 p-12">
          {originCursor ? (
            <a
              href={inboxReturnHref(originBefore, originCursor)}
              aria-label={t('messages.backToInbox')}
              className="nx-btn-ghost px-8"
            >
              <span aria-hidden="true">←</span>
            </a>
          ) : (
            <Link
              href={inboxReturnHref(originBefore)}
              prefetch={originBefore ? false : undefined}
              aria-label={t('messages.backToInbox')}
              className={`nx-btn-ghost px-8${originBefore ? '' : ' lg:hidden'}`}
            >
              <span aria-hidden="true">←</span>
            </Link>
          )}

          <Avatar displayName={title} size="md" />

          <div className="min-w-0 flex-1">
            <h1 id="conversation-heading" className="truncate text-base font-bold text-text">
              {title}
            </h1>
            <p className="truncate text-xs text-text-muted">
              {conversation.type === 'GROUP'
                ? conversation.participants.length >= 16
                  ? t('messages.membersShown', { count: conversation.participants.length })
                  : t('common.members', { count: conversation.participants.length })
                : others[0]?.handle
                  ? `@${others[0].handle}`
                  : t('messages.accountUnavailable')}
            </p>
            {presenceScope ? (
              <DirectPresence key={JSON.stringify(presenceScope)} scope={presenceScope} />
            ) : null}
          </div>

          {/*
          Group settings live on their own page rather than in a dropdown here. Renaming, adding and
          removing members are consequential and benefit from room to explain themselves — particularly
          "remove", which is irreversible from the removed person's side.
        */}
          {conversation.type === 'GROUP' ? (
            <Link href={`/messages/${conversation.id}/details`} className="nx-btn-secondary">
              {t('messages.details')}
            </Link>
          ) : (
            <Link href={`/messages/${conversation.id}/details`} className="nx-btn-ghost">
              {t('messages.options')}
            </Link>
          )}
        </header>

        {searchConversationId && canSearchConversation(conversation, searchConversationId) ? (
          <Link
            href={conversationSearchHref(searchConversationId)}
            prefetch={false}
            className="nx-btn-secondary inline-flex"
          >
            {t('messages.searchInConversation')}
          </Link>
        ) : null}

        {/*
        A count, never names. `omittedMembers` tells us how many accounts refused the add; naming them
        would report their privacy setting back to the person it was set against.
      */}
        {omitted && Number(omitted) > 0 ? (
          <div className="nx-card border-warning bg-warning-subtle p-12">
            <p className="text-sm text-text">
              {t('messages.omittedCount', { count: Number(omitted) })}
            </p>
            <p className="mt-2 text-xs text-text-muted">{t('messages.omittedHint')}</p>
          </div>
        ) : null}

        {conversation.muted ? (
          <p className="text-xs text-text-muted">
            {t('messages.mutedNote')}{' '}
            <Link href={`/messages/${conversation.id}/details`} className="underline">
              {t('messages.change')}
            </Link>
          </p>
        ) : null}

        {/* Native signed-history navigation cannot be cancelled by a concurrent read/realtime refresh. */}
        {olderPage || olderPosition ? (
          <nav
            aria-label={t(olderPage ? 'messages.pagination' : 'messages.olderMessages')}
            className={olderPage ? 'flex flex-wrap justify-center gap-8' : 'flex justify-center'}
          >
            {olderPage ? (
              <a
                href={conversationFromInboxHref(
                  conversation.id,
                  originBefore,
                  undefined,
                  originCursor,
                )}
                className="nx-btn-secondary"
              >
                {t('messages.backToLatest')}
              </a>
            ) : null}
            {olderPosition ? (
              <a
                href={messageHistoryHref(
                  conversation.id,
                  originBefore,
                  olderPosition,
                  originCursor,
                )}
                className="nx-btn-secondary"
              >
                {t('messages.olderMessages')}
              </a>
            ) : null}
          </nav>
        ) : null}

        <ConfirmedMessageList
          reviewHref={conversationFromInboxHref(
            conversation.id,
            originBefore,
            undefined,
            originCursor,
          )}
          empty={
            <div className="nx-card p-24 text-center">
              <p className="text-sm font-medium text-text">
                {olderPosition
                  ? t('messages.emptyHistoryPage')
                  : olderPage
                    ? t('messages.noOlderMessages')
                    : t('messages.noMessages')}
              </p>
              {!olderPosition ? (
                <p className="mt-4 text-xs text-text-muted">
                  {olderPage ? t('messages.startOfConversation') : t('messages.noMessagesHint')}
                </p>
              ) : null}
            </div>
          }
          rows={ordered.map((message, index) => (
            <li key={message.id}>
              <MessageBubble
                message={message}
                viewerId={viewerId}
                reportOptions={reportOptions}
                isGroup={conversation.type === 'GROUP'}
                /*
                  Whether to repeat the sender's name. Consecutive messages from one person in a group
                  read as a block, and repeating the name on each is visual noise that also makes the
                  conversation harder to scan for a change of speaker.
                */
                showSender={
                  conversation.type === 'GROUP' && ordered[index - 1]?.senderId !== message.senderId
                }
                canModerate={conversation.ownRole === 'ADMIN'}
              />
            </li>
          ))}
        />

        {typingNames.length > 0 ? (
          /*
          aria-live="polite" so a screen reader mentions it without interrupting. Not "assertive": a
          typing indicator is the definition of low-priority, and it is also transient — the server
          sends no "stopped typing" signal, so this expires on its own between polls.
        */
          <p aria-live="polite" className="px-12 text-xs italic text-text-muted">
            {typingNames.length === 1
              ? t('messages.typingOne', { name: typingNames[0] ?? '' })
              : t('messages.typingMany', { count: typingNames.length })}
          </p>
        ) : null}

        {conversation.readOnly === true ? (
          <div
            role="status"
            className="mx-12 mb-12 rounded-lg border border-border bg-surface-sunken p-12 text-sm"
          >
            <p className="font-semibold text-text">{t('messages.readOnlyTitle')}</p>
            <p className="mt-4 text-text-muted">{t('messages.readOnlyBody')}</p>
          </div>
        ) : pendingIncoming ? (
          <RequestDecision
            requestId={pendingIncoming.requestId}
            conversationId={conversation.id}
            senderName={others[0] ? participantName(others[0]) : t('messages.thisPerson')}
          />
        ) : (
          <MessageComposer
            key={viewerId + ':' + conversation.id}
            viewerId={viewerId}
            conversationId={conversation.id}
            maxAttachments={meta?.attachments?.maxPerMessage}
            gifSearch={meta?.capabilities?.gifSearch ?? false}
            gifProvider={meta?.gifProvider ?? null}
            video={meta?.capabilities?.videoUpload === true}
            document={
              meta?.attachments
                ? {
                    allowedTypes: meta.attachments.allowedDocumentTypes,
                    maxBytes: meta.attachments.maxDocumentBytes,
                  }
                : undefined
            }
            voice={
              meta?.attachments
                ? {
                    allowedTypes: meta.attachments.allowedAudioTypes,
                    maxSeconds: meta.attachments.maxAudioSeconds,
                    maxBytes: meta.attachments.maxAudioBytes,
                  }
                : undefined
            }
          />
        )}
      </section>
    </ConfirmedMessageProvider>
  );
}
