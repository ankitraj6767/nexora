import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { SearchResults } from '@/lib/types';
import { getT } from '@/i18n/server';
import { NewConversation } from './NewConversation';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('messages.newMessage'),
    // The query is in the URL. Same rule as /search: a crawled URL would publish what somebody typed.
    robots: { index: false, follow: false },
  };
}

/**
 * Starting a conversation.
 *
 * <h2>Why this is a search rather than a contact list</h2>
 * There is no "who can I message" endpoint, and building one from the friends list would be wrong in
 * both directions: it would exclude people you are allowed to message but are not friends with, and it
 * would include people whose `WHO_CAN_MESSAGE` setting will refuse you. The authority on whether a
 * message is permitted is the send itself, so this screen finds accounts and lets the server decide.
 *
 * That has a visible consequence worth being honest about: a person can appear here and still refuse a
 * message. The alternative — pre-filtering by asking about each candidate — would leak the setting to
 * anybody who could enumerate accounts, which is the thing the setting exists to prevent.
 *
 * <h2>People search is gated per candidate</h2>
 * `PROFILE_SEARCHABILITY` is applied to each result, and a block removes both directions. So this list
 * is already the set of accounts this viewer is allowed to discover — it is not a directory.
 */
export default async function NewMessagePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const query = (q ?? '').trim();
  const t = await getT();

  let results: SearchResults | null = null;
  let error: string | null = null;

  if (query !== '') {
    try {
      results = await api<SearchResults>(
        `/api/v1/search/users?q=${encodeURIComponent(query)}&limit=25`,
      );
    } catch (caught) {
      error = caught instanceof Error ? caught.message : t('messages.peopleSearchFailed');
    }
  }

  return (
    <section aria-labelledby="new-message-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/messages" aria-label={t('messages.backToInbox')} className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="new-message-heading" className="text-xl font-bold text-text">
          {t('messages.newMessage')}
        </h1>
      </div>

      {/*
        A plain GET form, so searching works before any JavaScript loads and the query stays shareable
        and back-button-able. The selection UI below it needs client state; finding people does not.
      */}
      <form action="/messages/new" method="get" role="search" className="flex gap-8">
        <label htmlFor="people-query" className="sr-only">
          {t('messages.peopleSearchLabel')}
        </label>
        <input
          id="people-query"
          name="q"
          type="search"
          defaultValue={query}
          placeholder={t('messages.peopleSearchPlaceholder')}
          autoComplete="off"
          className="nx-input"
        />
        <button type="submit" className="nx-btn-primary shrink-0">
          {t('common.search')}
        </button>
      </form>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{error}</p>
        </div>
      ) : null}

      {query === '' ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">{t('messages.newPrompt')}</p>
          <p className="mt-4 text-xs text-text-muted">{t('messages.newPromptHint')}</p>
        </div>
      ) : null}

      {results && results.results.length === 0 ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">{t('messages.peopleNone', { query })}</p>
          <p className="mt-4 text-xs text-text-muted">{t('messages.peopleNoneHint')}</p>
        </div>
      ) : null}

      {results && results.results.length > 0 ? (
        <NewConversation
          // Only USER hits can be messaged. The people endpoint returns only those, but filtering here
          // as well means a future change to that endpoint cannot put an unmessageable row in front of a
          // "Message" button.
          candidates={results.results
            .filter((hit) => hit.type === 'USER')
            .map((hit) => ({
              userId: hit.id,
              handle: hit.handle ?? '',
              displayName: hit.title,
              verified: hit.verified,
            }))}
        />
      ) : null}
    </section>
  );
}
