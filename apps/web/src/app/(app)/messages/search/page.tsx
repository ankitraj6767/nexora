import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { ConversationView, MessageView, Page } from '@/lib/types';
import {
  canSearchConversation,
  conversationSearchHref,
  messageSearchConversationId,
} from '@/lib/conversation-search';
import { relativeTime } from '@/lib/format';
import { getFormatLocale, getT } from '@/i18n/server';
import { NOINDEX } from '@/lib/seo';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messages.searchTitle'), robots: NOINDEX };
}

/**
 * Search inside the caller's own messages: `GET /api/v1/messages/search`.
 *
 * The server decides everything about what is findable — only conversations the caller is in, only messages from
 * after they joined, never an unsent or self-hidden message, nothing from an account in a block with them and
 * nothing in an unaccepted request. This page renders what comes back and pages by the opaque cursor, which is
 * bound to the caller and the query, so it is passed back untouched.
 *
 * A GET form rather than client state: the query is in the URL, so back/forward and reload work, and the page
 * is a Server Component that needs no client bundle. The URL is `noindex` and disallowed in `robots.ts`.
 */
const MAX_QUERY = 200;

export default async function MessageSearchPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string | string[];
    cursor?: string | string[];
    conversationId?: string | string[];
  }>;
}) {
  const { q, cursor: requestedCursor, conversationId: requestedConversation } = await searchParams;
  const t = await getT();
  const locale = await getFormatLocale();
  const query = typeof q === 'string' ? q.trim().slice(0, MAX_QUERY) : '';
  const cursor = typeof requestedCursor === 'string' ? requestedCursor : undefined;
  const scoped = requestedConversation !== undefined;
  const conversationId = messageSearchConversationId(requestedConversation);
  let scopeUnavailable =
    scoped && (!conversationId || Array.isArray(q) || Array.isArray(requestedCursor));
  let scopedVerified = false;

  // Merely opening the blank form does not read the conversation or its messages.
  if (conversationId && !scopeUnavailable && query !== '') {
    try {
      const context = await api<Pick<ConversationView, 'id' | 'request'>>(
        `/api/v1/conversations/${conversationId}`,
      );
      scopedVerified = canSearchConversation(context, conversationId);
    } catch {
      // The exact scope is unavailable; don't fall back to global search or display metadata.
    }
    scopeUnavailable = !scopedVerified;
  }

  let page: Page<MessageView> | null = null;
  let error: string | null = null;
  if (!scopeUnavailable && query !== '') {
    const params = new URLSearchParams({ q: query, limit: '20' });
    if (conversationId) params.set('conversationId', conversationId);
    if (cursor) params.set('cursor', cursor);
    try {
      const results = await api<Page<MessageView>>(`/api/v1/messages/search?${params}`);
      if (
        conversationId &&
        (!Array.isArray(results?.items) ||
          results.items.some((message) => message?.conversationId !== conversationId))
      ) {
        scopeUnavailable = true;
      } else {
        page = results;
      }
    } catch (caught) {
      if (conversationId && caught instanceof ApiError && [401, 403, 404].includes(caught.status)) {
        scopeUnavailable = true;
      } else {
        error =
          caught instanceof ApiError && caught.status === 429
            ? t('messages.searchRateLimited')
            : caught instanceof ApiError && !scoped
              ? caught.message
              : t('messages.searchError');
      }
    }
  }

  const backToThread = scopedVerified && !scopeUnavailable && conversationId;
  const searchHref = (at?: string) =>
    conversationId
      ? conversationSearchHref(conversationId, query, at)
      : `/messages/search?q=${encodeURIComponent(query)}${at ? `&cursor=${encodeURIComponent(at)}` : ''}`;

  // Projecting a cursor window may leave no visible rows even when there is another page.
  const returnedCursor = page?.nextCursor;
  const nextCursor =
    typeof returnedCursor === 'string' &&
    returnedCursor.length > 0 &&
    returnedCursor.trim() === returnedCursor &&
    returnedCursor !== cursor
      ? returnedCursor
      : undefined;
  const unusableContinuation = returnedCursor != null && nextCursor === undefined;

  return (
    <section aria-labelledby="message-search-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link
          href={backToThread ? `/messages/${backToThread}` : '/messages'}
          prefetch={scoped ? false : undefined}
          className="nx-btn-ghost px-8"
          aria-label={t(backToThread ? 'messages.backToConversation' : 'messages.backToInbox')}
        >
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>
        </Link>
        <h1 id="message-search-heading" className="text-xl font-bold text-text">
          {t(scoped ? 'messages.searchInConversation' : 'messages.searchTitle')}
        </h1>
      </div>

      {scopeUnavailable ? (
        <div role="alert" className="nx-card p-24 text-center">
          {t('messages.searchConversationUnavailable')}
        </div>
      ) : (
        <form role="search" action="/messages/search" method="get" className="flex gap-8">
          {conversationId ? (
            <input type="hidden" name="conversationId" value={conversationId} />
          ) : null}
          <label htmlFor="message-search-q" className="sr-only">
            {t('messages.searchLabel')}
          </label>
          <input
            id="message-search-q"
            name="q"
            type="search"
            defaultValue={query}
            maxLength={MAX_QUERY}
            required
            autoComplete="off"
            placeholder={t('messages.searchPlaceholder')}
            className="nx-input flex-1"
          />
          <button type="submit" className="nx-btn-primary">
            {t('messages.searchSubmit')}
          </button>
        </form>
      )}

      {scopeUnavailable ? null : query === '' ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t(scoped ? 'messages.searchConversationHint' : 'messages.searchHint')}
        </p>
      ) : error ? (
        <div className="nx-card p-24 text-center" role="alert">
          <p className="text-sm text-text">{error}</p>
          <Link
            href={searchHref()}
            prefetch={scoped ? false : undefined}
            className="nx-btn-secondary mt-16"
          >
            {t('common.retry')}
          </Link>
        </div>
      ) : page?.items.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted" role="status">
          {nextCursor
            ? t('messages.searchEmptyPage')
            : unusableContinuation
              ? t('messages.searchError')
              : cursor
                ? t('messages.searchNoMore')
                : t('messages.searchEmpty', { query })}
        </p>
      ) : page ? (
        <>
          <p className="sr-only" role="status">
            {t('messages.searchCount', { count: page.items.length })}
          </p>
          <ul className="nx-card divide-y divide-border">
            {page.items.map((message) => (
              <li key={message.id}>
                <Link
                  href={`/messages/${message.conversationId}`}
                  prefetch={scoped ? false : undefined}
                  className="nx-focusable block p-12 transition-colors duration-fast hover:bg-surface-hover"
                >
                  <span className="flex items-baseline gap-8">
                    <span className="truncate text-sm font-semibold text-text">
                      {message.senderDisplayName ??
                        (message.senderHandle
                          ? `@${message.senderHandle}`
                          : t('messages.thisPerson'))}
                    </span>
                    <time
                      dateTime={message.sentAt}
                      className="ms-auto shrink-0 text-xs text-text-muted"
                    >
                      {relativeTime(message.sentAt, locale)}
                    </time>
                  </span>
                  <span className="mt-4 line-clamp-2 block text-sm text-text-muted">
                    {message.body ?? t('messages.searchMediaOnly')}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {nextCursor ? (
        <nav aria-label={t('messages.pagination')} className="flex justify-center">
          <Link href={searchHref(nextCursor)} prefetch={false} className="nx-btn-secondary">
            {t('messages.searchMore')}
          </Link>
        </nav>
      ) : null}
    </section>
  );
}
