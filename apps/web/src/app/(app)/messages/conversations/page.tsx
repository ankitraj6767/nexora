import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { NOINDEX } from '@/lib/seo';
import { getViewer } from '@/lib/viewer';
import {
  CONVERSATION_QUERY_MAX,
  conversationFindHref,
  conversationSearchOwner,
  conversationSearchPosition,
  loadConversationSearch,
} from '@/lib/conversation-search-page';
import { ConversationRow } from '../ConversationRow';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messages.findConversations'), robots: NOINDEX };
}

/** Current authorized conversation titles/visible participants, not message content. A blank
 * form never searches; only native q-bound continuation can reach a further candidate window. */
export default async function ConversationFindPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; cursor?: string | string[] }>;
}) {
  const { q, cursor } = await searchParams;
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const position = conversationSearchPosition(q, cursor);
  const viewerId = viewer?.kind === 'signed-in' ? viewer.me?.userId : undefined;
  const owner = conversationSearchOwner(viewerId) ? viewerId : undefined;
  const result =
    typeof owner === 'string' && position.kind === 'search'
      ? await loadConversationSearch(owner, position)
      : position.kind === 'invalid'
        ? {
            kind:
              position.reason === 'cursor'
                ? ('invalid-cursor' as const)
                : ('invalid-query' as const),
          }
        : { kind: 'idle' as const };
  const currentPage = result.kind === 'page' ? result : null;
  const error =
    result.kind === 'invalid-cursor'
      ? t('messages.findInvalidCursor')
      : result.kind === 'invalid-query'
        ? t('messages.findInvalidQuery')
        : result.kind === 'unavailable' || !owner
          ? t('messages.searchError')
          : result.kind === 'rate-limited'
            ? t('messages.searchRateLimited')
            : null;
  return (
    <section aria-labelledby="conversation-find-heading" className="space-y-16">
      <div className="flex flex-wrap items-center gap-12">
        <Link
          href="/messages"
          prefetch={false}
          className="nx-btn-ghost px-8"
          aria-label={t('messages.backToInbox')}
        >
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>
        </Link>
        <h1 id="conversation-find-heading" className="text-xl font-bold text-text">
          {t('messages.findConversations')}
        </h1>
        <Link href="/messages/search" prefetch={false} className="nx-btn-secondary ms-auto">
          {t('messages.searchLink')}
        </Link>
      </div>
      <form role="search" action="/messages/conversations" method="get" className="flex gap-8">
        <label htmlFor="conversation-find-q" className="sr-only">
          {t('messages.findSearchLabel')}
        </label>
        <input
          id="conversation-find-q"
          name="q"
          type="search"
          defaultValue={position.query}
          maxLength={CONVERSATION_QUERY_MAX * 2}
          required
          autoComplete="off"
          placeholder={t('messages.findSearchPlaceholder')}
          className="nx-input min-w-0 flex-1"
        />
        <button type="submit" className="nx-btn-primary">
          {t('messages.searchSubmit')}
        </button>
      </form>
      <p className="text-sm text-text-muted">{t('messages.findHint')}</p>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{error}</p>
          {position.query && result.kind !== 'invalid-query' ? (
            <a
              href={conversationFindHref(
                position.query,
                result.kind === 'invalid-cursor'
                  ? undefined
                  : position.kind === 'search'
                    ? position.cursor
                    : undefined,
              )}
              className="nx-btn-secondary mt-16"
            >
              {t(result.kind === 'invalid-cursor' ? 'messages.findRestart' : 'common.retry')}
            </a>
          ) : null}
        </div>
      ) : null}
      {currentPage ? (
        <>
          {currentPage.items.length === 0 ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t(
                currentPage.nextCursor
                  ? 'messages.findEmptyContinue'
                  : position.kind === 'search' && position.cursor
                    ? 'messages.findNoMore'
                    : 'messages.findEmpty',
              )}
            </p>
          ) : (
            <ul aria-label={t('messages.findResults')} className="nx-card divide-y divide-border">
              {currentPage.items.map((conversation) => (
                <li key={conversation.id} data-conversation-search-result={conversation.id}>
                  <ConversationRow
                    conversation={conversation}
                    viewerId={owner ?? ''}
                    documentNavigation
                  />
                </li>
              ))}
            </ul>
          )}
          {currentPage.nextCursor ? (
            <nav
              aria-label={t('messages.pagination')}
              className="flex flex-wrap justify-center gap-8"
            >
              <a
                href={conversationFindHref(position.query, currentPage.nextCursor)}
                className="nx-btn-secondary"
              >
                {t('messages.searchMore')}
              </a>
            </nav>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
