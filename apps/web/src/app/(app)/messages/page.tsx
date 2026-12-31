import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { PendingRequestCount, ProfileView } from '@/lib/types';
import { isIncomingRequest } from '@/lib/conversations';
import { inboxReturnHref } from '@/lib/inbox-navigation';
import { loadInboxPage, inboxNextHref, InvalidInboxCursor } from '@/lib/inbox-page';
import { getT } from '@/i18n/server';
import type { Translator } from '@/i18n/translate';
import { InboxList } from './InboxList';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav.messages') };
}

/**
 * The inbox.
 *
 * <h2>Why this page filters the list it was given</h2>
 * `GET /conversations` deliberately includes pending first-contact requests, so a client does not need
 * a second call to discover them. It is this page's job to route them: an **incoming** pending request
 * is removed from the inbox and counted into the banner, while an **outgoing** one stays and renders as
 * an ordinary conversation.
 *
 * That asymmetry is load-bearing and is not a styling choice. From the sender's side a message request
 * must be indistinguishable from a delivered message, because a sender who can tell they were filtered
 * will try another route in — a second account, a mention, a comment. So there is no "pending" badge on
 * an outgoing row anywhere in this UI, and `MessageSent.delivered` is dropped in the action layer
 * rather than passed to a component that might render it.
 *
 * <h2>Pagination</h2>
 * New reads use the backend's viewer-visible signed keyset, including empty conversations and
 * incoming requests. A timestamp-only before query is retained for existing legacy bookmarks.
 * The signed server continuation, not the filtered visible rows, controls the next page.
 */

const PAGE_SIZE = 20;

/** Only current-page navigation carries this display filter; it is never sent to the API. */
function withUnread(href: string, unreadOnly: boolean): string {
  return unreadOnly ? `${href}${href.includes('?') ? '&' : '?'}unread=1` : href;
}

export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<{
    before?: string | string[];
    cursor?: string | string[];
    unread?: string | string[];
  }>;
}) {
  const { before, cursor, unread } = await searchParams;
  const unreadOnly = unread === '1';
  const invalidUnread = unread !== undefined && !unreadOnly;
  const t = await getT();

  // Three independent reads. `Promise.all` rather than sequential awaits because none depends on
  // another, and the inbox is the slowest of the three — waiting for the counts first would add its
  // latency to a page that cannot render without the list anyway.
  //
  // A failed request count must not take down a working inbox or make its separate request queue
  // unreachable. Keep the count unknown until confirmed. The conversation list is different:
  // without it there is no page, so its failure is rendered as an error state below.
  // A tagged result rather than `catch(e => e)`. Returning the error itself collapses the union to
  // `unknown`, which then needs a cast at every use — and a cast is exactly what should not be reached
  // for here, because the whole point is that this value might not be a conversation list.
  const [inboxResult, requestCount, me] = await Promise.all([
    loadInboxPage(before, cursor, PAGE_SIZE).then(
      (page) => ({ ok: true as const, page }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    api<PendingRequestCount>('/api/v1/message-requests/count').catch(() => null),
    api<ProfileView>('/api/v1/users/me'),
  ]);
  const pendingRequests = requestCount?.pending ?? null;

  if (!inboxResult.ok) {
    const invalid = inboxResult.error instanceof InvalidInboxCursor;
    const message = invalid
      ? t('messages.invalidInboxCursor')
      : inboxResult.error instanceof ApiError
        ? inboxResult.error.message
        : t('messages.loadError');
    const retryHref = withUnread(
      invalid ? '/messages' : inboxReturnHref(before, cursor),
      unreadOnly,
    );
    return (
      <section aria-labelledby="messages-heading" className="space-y-16">
        <Header pending={pendingRequests} t={t} />
        {invalidUnread ? (
          <p role="alert" className="text-sm text-text-muted">
            {t('messages.inboxFilterInvalid')}
          </p>
        ) : null}
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{message}</p>
          {!invalid ? (
            <p className="mt-4 text-xs text-text-muted">{t('messages.loadErrorHint')}</p>
          ) : null}
          {/*
            A link to itself, not a client-side retry button. This is a Server Component, so there is
            no local state to re-run — navigating is what actually refetches, and a button that only
            looked like it retried would be worse than a link that does.
          */}
          <a href={retryHref} className="nx-btn-secondary mt-16">
            {t(invalid ? 'messages.backToTop' : 'common.retry')}
          </a>
        </div>
      </section>
    );
  }

  const viewerId = me.userId ?? '';
  const {
    items: conversations,
    next: nextPosition,
    older: olderPage,
    before: originBefore,
    cursor: originCursor,
  } = inboxResult.page;
  const inbox = conversations.filter((conversation) => !isIncomingRequest(conversation));
  const visible = unreadOnly
    ? inbox.filter(
        (conversation) =>
          Number.isSafeInteger(conversation.unreadCount) && conversation.unreadCount > 0,
      )
    : inbox;
  const pageHref = inboxReturnHref(originBefore, originCursor);

  // Incoming requests are deliberately omitted from the visible inbox, never from the
  // backend's already-authorized opaque continuation.
  const latestHref = withUnread('/messages', unreadOnly);
  return (
    <section aria-labelledby="messages-heading" className="space-y-16">
      <Header pending={pendingRequests} t={t} />

      <nav aria-label={t('messages.inboxPageFilter')} className="flex flex-wrap gap-8">
        <a
          href={pageHref}
          aria-current={!unreadOnly ? 'true' : undefined}
          className={!unreadOnly ? 'nx-btn-primary' : 'nx-btn-secondary'}
        >
          {t('messages.inboxAllPage')}
        </a>
        <a
          href={withUnread(pageHref, true)}
          aria-current={unreadOnly ? 'true' : undefined}
          className={unreadOnly ? 'nx-btn-primary' : 'nx-btn-secondary'}
        >
          {t('messages.inboxUnreadPage')}
        </a>
      </nav>
      {invalidUnread ? (
        <p role="alert" className="text-sm text-text-muted">
          {t('messages.inboxFilterInvalid')}
        </p>
      ) : null}

      {unreadOnly && visible.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t('messages.inboxNoUnreadPage')}
        </p>
      ) : inbox.length === 0 ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">
            {nextPosition
              ? t('messages.emptyPage')
              : t(olderPage ? 'messages.noOlder' : 'messages.empty')}
          </p>
          {!nextPosition ? (
            <>
              <p className="mt-4 text-xs text-text-muted">
                {olderPage ? t('messages.endOfInbox') : t('messages.emptyHint')}
              </p>
              {olderPage ? (
                <a href={latestHref} className="nx-btn-secondary mt-16">
                  {t('messages.backToTop')}
                </a>
              ) : (
                <Link href="/messages/new" className="nx-btn-primary mt-16">
                  {t('messages.newMessage')}
                </Link>
              )}
            </>
          ) : null}
        </div>
      ) : (
        // The filter box is client-side over this page only; see InboxList for why it is not a search.
        <InboxList
          conversations={visible}
          unreadOnly={unreadOnly}
          viewerId={viewerId}
          inboxBefore={originBefore}
          inboxCursor={originCursor}
        />
      )}

      {nextPosition || (olderPage && (inbox.length > 0 || unreadOnly)) ? (
        <nav aria-label={t('messages.pagination')} className="flex flex-wrap justify-center gap-8">
          {olderPage ? (
            <a href={latestHref} className="nx-btn-secondary">
              {t('messages.backToTop')}
            </a>
          ) : null}
          {nextPosition ? (
            <a
              href={withUnread(inboxNextHref(nextPosition), unreadOnly)}
              className="nx-btn-secondary"
            >
              {t('messages.olderConversations')}
            </a>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}

/**
 * The heading, with a stable entry to the separate request queue. Only a known positive count
 * adds a banner; a request count is never folded into the unread badge.
 */
function Header({ pending, t }: { pending: number | null; t: Translator }) {
  const showCount = pending !== null && Number.isSafeInteger(pending) && pending > 0;
  return (
    <div className="space-y-16">
      <div className="flex items-center gap-12">
        <h1 id="messages-heading" className="text-xl font-bold text-text">
          {t('nav.messages')}
        </h1>
        <Link href="/messages/new" className="nx-btn-primary ms-auto">
          {t('messages.newMessage')}
        </Link>
      </div>
      <div className="flex flex-wrap gap-8">
        <Link href="/messages/conversations" prefetch={false} className="nx-btn-secondary">
          {t('messages.findConversations')}
        </Link>
        <Link href="/messages/search" className="nx-btn-secondary">
          {t('messages.searchLink')}
        </Link>
      </div>

      <Link
        href="/messages/requests"
        prefetch={false}
        className="nx-focusable nx-card flex items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover"
      >
        {showCount ? (
          <span className="flex size-40 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-sm font-semibold text-accent-text">
            {pending > 99 ? '99+' : pending}
          </span>
        ) : null}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-text">
            {showCount
              ? t('messages.requestCount', { count: pending })
              : t('messages.requestsTitle')}
          </span>
          {showCount ? (
            <span className="block text-xs text-text-muted">{t('messages.requestBannerHint')}</span>
          ) : null}
        </span>
        <span
          aria-hidden="true"
          className="inline-block shrink-0 text-text-subtle rtl:-scale-x-100"
        >
          →
        </span>
      </Link>
    </div>
  );
}
