import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { readSearchParams } from '@/lib/search-params';
import type { SearchResults } from '@/lib/types';
import { OwnListPage } from '../OwnListPage';
import { AddCloseFriend, type Candidate } from './AddCloseFriend';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('settings.closeFriends'),
    // The search query is in the URL, and a crawled URL would publish what somebody typed.
    robots: { index: false, follow: false },
  };
}

/**
 * Your close friends, and adding more through people search.
 *
 * <h2>Search, then let the server decide</h2>
 * Only a friend can be a close friend, and there is no endpoint that lists "friends matching this name". So this
 * finds people through `GET /search/users` — already gated per candidate by searchability and blocks — and the add
 * itself is the authority: a non-friend is refused with `NOT_A_FRIEND`, which the row says in plain words. The
 * search is a plain GET form, so it works before any JavaScript loads.
 */
export default async function CloseFriendsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams;
  const params = readSearchParams({ q });
  const query = (params?.q ?? '').trim();
  const t = await getT();

  let candidates: Candidate[] | null = null;
  let searchError = params === null;
  if (query !== '') {
    try {
      const results = await api<SearchResults>(
        `/api/v1/search/users?q=${encodeURIComponent(query)}&limit=15`,
      );
      candidates = results.results
        .filter((hit) => hit.type === 'USER' && hit.handle)
        .map((hit) => ({
          userId: hit.id,
          handle: hit.handle ?? '',
          displayName: hit.title,
          verified: hit.verified,
        }));
    } catch {
      searchError = true;
    }
  }

  return (
    <OwnListPage kind="closeFriends">
      <section aria-labelledby="add-close-friends" className="nx-card space-y-12 p-16">
        <div>
          <h2 id="add-close-friends" className="text-base font-semibold">
            {t('settings.closeFriendsPage.addTitle')}
          </h2>
          <p className="mt-2 text-xs text-text-muted">{t('settings.closeFriendsPage.addHint')}</p>
        </div>

        <form action="/settings/close-friends" method="get" role="search" className="flex gap-8">
          <label htmlFor="close-friend-query" className="sr-only">
            {t('settings.closeFriendsPage.searchLabel')}
          </label>
          <input
            id="close-friend-query"
            name="q"
            type="search"
            defaultValue={query}
            placeholder={t('settings.closeFriendsPage.searchPlaceholder')}
            autoComplete="off"
            className="nx-input"
          />
          <button type="submit" className="nx-btn-primary shrink-0">
            {t('common.search')}
          </button>
        </form>

        {searchError ? (
          <div role="alert" className="text-center text-sm text-danger">
            <p>{t('settings.closeFriendsPage.searchFailed')}</p>
            <a
              href={
                query
                  ? `/settings/close-friends?q=${encodeURIComponent(query)}`
                  : '/settings/close-friends'
              }
              className="nx-btn-secondary mt-8"
            >
              {t('common.retry')}
            </a>
          </div>
        ) : null}

        {candidates?.length === 0 ? (
          <p className="text-center text-sm text-text-muted">
            {t('settings.closeFriendsPage.noResults', { query })}
          </p>
        ) : null}

        {candidates && candidates.length > 0 ? <AddCloseFriend candidates={candidates} /> : null}
      </section>
    </OwnListPage>
  );
}
