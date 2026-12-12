import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { ConversationView, PendingRequestCount, ProfileView } from '@/lib/types';
import { isIncomingRequest } from '@/lib/conversations';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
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
 * The response is a bare array with no cursor object; the next page's `before` is the last row's
 * `lastMessageAt`. End of list is detected by a short array, never by comparing against the requested
 * limit — the server silently clamps an oversized limit instead of rejecting it, so a full-looking page
 * can still be the last one.
 */

const PAGE_SIZE = 20;

export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ before?: string }>;
}) {
  const { before } = await searchParams;
  const t = await getT();

  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (before) {
    query.set('before', before);
  }

  // Three independent reads. `Promise.all` rather than sequential awaits because none depends on
  // another, and the inbox is the slowest of the three — waiting for the counts first would add its
  // latency to a page that cannot render without the list anyway.
  //
  // The two counts degrade to a non-blocking absence: a failed badge must not take down a working
  // inbox, so each catch yields a neutral value rather than propagating. The conversation list is
  // different — without it there is no page, so its failure is rendered as an error state below.
  // A tagged result rather than `catch(e => e)`. Returning the error itself collapses the union to
  // `unknown`, which then needs a cast at every use — and a cast is exactly what should not be reached
  // for here, because the whole point is that this value might not be a conversation list.
  const [inboxResult, requestCount, me] = await Promise.all([
    api<ConversationView[]>(`/api/v1/conversations?${query}`).then(
      (items) => ({ ok: true as const, items }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    api<PendingRequestCount>('/api/v1/message-requests/count').catch(() => ({ pending: 0 })),
    api<ProfileView>('/api/v1/users/me'),
  ]);

  if (!inboxResult.ok) {
    const message =
      inboxResult.error instanceof ApiError ? inboxResult.error.message : t('messages.loadError');
    return (
      <section aria-labelledby="messages-heading" className="space-y-16">
        <Header pending={requestCount.pending} t={t} />
        <div className="nx-card p-24 text-center">
          <p className="text-sm text-text">{message}</p>
          <p className="mt-4 text-xs text-text-muted">{t('messages.loadErrorHint')}</p>
          {/*
            A link to itself, not a client-side retry button. This is a Server Component, so there is
            no local state to re-run — navigating is what actually refetches, and a button that only
            looked like it retried would be worse than a link that does.
          */}
          <Link href="/messages" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      </section>
    );
  }

  const viewerId = me.userId ?? '';
  const conversations = inboxResult.items;
  const inbox = conversations.filter((conversation) => !isIncomingRequest(conversation));

  /*
   * The cursor comes from the *unfiltered* page, not from `inbox`.
   *
   * Those differ whenever the last row of a page is an incoming request, and taking the cursor from the
   * filtered list would then skip every conversation between the last visible row and the request —
   * silently, with no short page to hint at it. The page-full test is against the server's array for the
   * same reason.
   */
  const nextCursor =
    conversations.length === PAGE_SIZE ? conversations.at(-1)?.lastMessageAt : undefined;

  return (
    <section aria-labelledby="messages-heading" className="space-y-16">
      <Header pending={requestCount.pending} t={t} />

      {inbox.length === 0 ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">
            {nextCursor
              ? t('messages.emptyPage')
              : t(before ? 'messages.noOlder' : 'messages.empty')}
          </p>
          {!nextCursor ? (
            <>
              <p className="mt-4 text-xs text-text-muted">
                {before ? t('messages.endOfInbox') : t('messages.emptyHint')}
              </p>
              {before ? (
                <Link href="/messages" className="nx-btn-secondary mt-16">
                  {t('messages.backToTop')}
                </Link>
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
          conversations={inbox}
          viewerId={viewerId}
          inboxBefore={canonicalInboxBefore(before)}
        />
      )}

      {nextCursor ? (
        <nav aria-label={t('messages.pagination')} className="flex justify-center">
          <Link
            href={`/messages?before=${encodeURIComponent(nextCursor)}`}
            className="nx-btn-secondary"
          >
            {t('messages.olderConversations')}
          </Link>
        </nav>
      ) : null}
    </section>
  );
}

/**
 * The heading, plus the requests banner when there is anything to decide.
 *
 * The pending count is never folded into the unread badge, deliberately: a request is a decision
 * ("do I want to hear from this person") and an unread message is a task ("read this"). Merging them
 * would put a stranger's first contact into the same number as a friend's reply, which is precisely
 * the distinction the request queue exists to preserve.
 */
function Header({ pending, t }: { pending: number; t: Translator }) {
  return (
    <div className="space-y-16">
      <div className="flex items-center gap-12">
        <h1 id="messages-heading" className="text-xl font-bold text-text">
          {t('nav.messages')}
        </h1>
        <Link href="/messages/search" className="nx-btn-secondary ms-auto">
          {t('messages.searchLink')}
        </Link>
        <Link href="/messages/new" className="nx-btn-primary">
          {t('messages.newMessage')}
        </Link>
      </div>

      {pending > 0 ? (
        <Link
          href="/messages/requests"
          className="nx-focusable nx-card flex items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover"
        >
          <span className="flex size-40 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-sm font-semibold text-accent-text">
            {pending > 99 ? '99+' : pending}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-text">
              {t('messages.requestCount', { count: pending })}
            </span>
            <span className="block text-xs text-text-muted">{t('messages.requestBannerHint')}</span>
          </span>
          <span
            aria-hidden="true"
            className="inline-block shrink-0 text-text-subtle rtl:-scale-x-100"
          >
            →
          </span>
        </Link>
      ) : null}
    </div>
  );
}
