import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { MessageView, Page } from '@/lib/types';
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
  searchParams: Promise<{ q?: string; cursor?: string }>;
}) {
  const { q = '', cursor } = await searchParams;
  const t = await getT();
  const locale = await getFormatLocale();
  const query = q.trim().slice(0, MAX_QUERY);

  let page: Page<MessageView> | null = null;
  let error: string | null = null;
  if (query !== '') {
    const params = new URLSearchParams({ q: query, limit: '20' });
    if (cursor) {
      params.set('cursor', cursor);
    }
    try {
      page = await api<Page<MessageView>>(`/api/v1/messages/search?${params}`);
    } catch (caught) {
      error =
        caught instanceof ApiError && caught.status === 429
          ? t('messages.searchRateLimited')
          : caught instanceof ApiError
            ? caught.message
            : t('messages.searchError');
    }
  }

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
        <Link href="/messages" className="nx-btn-ghost px-8" aria-label={t('messages.backToInbox')}>
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>
        </Link>
        <h1 id="message-search-heading" className="text-xl font-bold text-text">
          {t('messages.searchTitle')}
        </h1>
      </div>

      <form role="search" action="/messages/search" method="get" className="flex gap-8">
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

      {query === '' ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t('messages.searchHint')}
        </p>
      ) : error ? (
        <div className="nx-card p-24 text-center" role="alert">
          <p className="text-sm text-text">{error}</p>
          <Link
            href={`/messages/search?q=${encodeURIComponent(query)}`}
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
          <Link
            href={`/messages/search?q=${encodeURIComponent(query)}&cursor=${encodeURIComponent(nextCursor)}`}
            prefetch={false}
            className="nx-btn-secondary"
          >
            {t('messages.searchMore')}
          </Link>
        </nav>
      ) : null}
    </section>
  );
}
