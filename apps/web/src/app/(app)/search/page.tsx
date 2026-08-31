import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { RecentSearch, SearchHit, SearchResults, Trending } from '@/lib/types';
import { compactCount, relativeTime } from '@/lib/format';
import { Avatar } from '../Avatar';
import { SearchBox } from './SearchBox';
import { ClearHistory } from './ClearHistory';

export const metadata: Metadata = {
  title: 'Search',
  // The query is in the URL, so this page must never be indexed: a crawled search URL would publish
  // whatever somebody typed.
  robots: { index: false, follow: false },
};

/**
 * Search.
 *
 * <h2>Tabs map to endpoints, not to client-side filters</h2>
 * `/search`, `/search/users`, `/search/posts` and `/search/hashtags` are four different queries with four
 * different gates — post search pre-filters the index to non-private audiences, people search applies
 * `PROFILE_SEARCHABILITY` per candidate, and hashtag search is ungated because a hashtag document has no
 * author. Fetching everything and filtering in the browser would collapse four correct queries into one
 * wrong one.
 *
 * <h2>No result count</h2>
 * The API deliberately omits a total, because the number of index matches is not the number of results
 * the viewer may see. This page does not compute one either — `results.length` above a list is fine, "of
 * 312" is not.
 *
 * <h2>Empty query is a real state, not an error</h2>
 * With no query this shows recent searches and trending, which is the useful thing to put there. It is
 * also where the history controls live, because a search history is among the most sensitive things the
 * product stores and erasing it must not require erasing the account.
 */

const TABS = [
  { key: 'all', label: 'Top', path: '/api/v1/search' },
  { key: 'people', label: 'People', path: '/api/v1/search/users' },
  { key: 'posts', label: 'Posts', path: '/api/v1/search/posts' },
  { key: 'tags', label: 'Tags', path: '/api/v1/search/hashtags' },
] as const;

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; tab?: string }>;
}) {
  const { q, tab } = await searchParams;
  const query = (q ?? '').trim();
  const active = TABS.find((candidate) => candidate.key === tab) ?? TABS[0];

  // No query: the discovery surface. Recent searches and trending, both allowed to fail alone.
  if (query === '') {
    const [recent, trending] = await Promise.all([
      api<RecentSearch[]>('/api/v1/search/recent').catch(() => null),
      api<Trending>('/api/v1/search/trending?limit=10').catch(() => null),
    ]);

    return (
      <div className="space-y-24">
        {/*
          Visually hidden, and present rather than omitted.

          This page had no `h1` at all until `accessibility.spec.ts` grew a check for it — only the `h2`s over
          Recent and Trending — which leaves a screen-reader user without a title for the page and makes the
          document outline start at level two. A *visible* "Search" heading directly above a search box is
          redundant clutter for everybody who can see the box, so it is announced and not drawn. The feed does the
          same thing for the same reason, through the composer's hidden label.
        */}
        <h1 className="sr-only">Search</h1>

        <SearchBox initialQuery="" tab={active.key} />

        {recent && recent.length > 0 ? (
          <section aria-labelledby="recent-heading" className="space-y-8">
            <div className="flex items-center justify-between">
              <h2 id="recent-heading" className="text-base font-semibold">
                Recent
              </h2>
              <ClearHistory />
            </div>
            <ul className="nx-card divide-y divide-border">
              {recent.map((entry) => (
                <li key={`${entry.query}-${entry.searchedAt}`}>
                  <Link
                    href={`/search?q=${encodeURIComponent(entry.query)}`}
                    className="nx-focusable flex min-h-tap items-center justify-between gap-8 px-12 hover:bg-surface-hover"
                  >
                    <span className="truncate text-sm text-text">{entry.query}</span>
                    <time dateTime={entry.searchedAt} className="shrink-0 text-xs text-text-muted">
                      {relativeTime(entry.searchedAt)}
                    </time>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="trending-heading" className="space-y-8">
          <h2 id="trending-heading" className="text-base font-semibold">
            Trending
          </h2>

          {/*
            Three distinct states, and conflating any two of them would misinform.

            `computedAt` absent means the trending computation has never run — "not available yet".
            `computedAt` present with no terms means it ran and found nothing trending.
            The server went out of its way to make those distinguishable rather than backfilling from raw
            popularity, so the UI honours the distinction instead of rendering both as an empty list.
          */}
          {!trending?.computedAt ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              Trending is not available yet. It appears once the platform has enough activity to
              compute it.
            </p>
          ) : trending.terms.length === 0 ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              Nothing is trending right now.
            </p>
          ) : (
            <ul className="nx-card divide-y divide-border">
              {trending.terms.map((term) => (
                <li key={term.term}>
                  <Link
                    href={`/search?q=${encodeURIComponent(term.term)}`}
                    className="nx-focusable flex min-h-tap items-center justify-between gap-8 px-12 hover:bg-surface-hover"
                  >
                    <span className="truncate text-sm font-medium text-text">{term.term}</span>
                    <span className="shrink-0 text-xs text-text-muted">
                      {compactCount(term.volume)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    );
  }

  let results: SearchResults | null = null;
  let error: string | null = null;

  try {
    results = await api<SearchResults>(`${active.path}?q=${encodeURIComponent(query)}&limit=25`);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : 'We could not run that search.';
  }

  return (
    <div className="space-y-16">
      {/*
        Names the query, not just the surface. A screen-reader user arriving here has usually just submitted the
        box, so "Search results for cycling" confirms what was searched — which the visible page conveys through
        the box's own value and cannot convey to somebody who is not looking at it.

        Hidden for the same reason as the empty-state heading above: the box is directly beneath it.
      */}
      <h1 className="sr-only">Search results for {query}</h1>

      <SearchBox initialQuery={query} tab={active.key} />

      <nav aria-label="Search filters" className="flex gap-4 border-b border-border">
        {TABS.map((candidate) => {
          const isActive = candidate.key === active.key;
          return (
            <Link
              key={candidate.key}
              href={`/search?q=${encodeURIComponent(query)}&tab=${candidate.key}`}
              aria-current={isActive ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
                isActive
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {candidate.label}
            </Link>
          );
        })}
      </nav>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href={`/search?q=${encodeURIComponent(query)}`} className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : null}

      {results?.degraded ? (
        // Surfaced rather than swallowed: the server tells us the index was incomplete, and implying
        // otherwise would make a partial result look like the whole truth.
        <p className="nx-card p-12 text-xs text-warning">
          Showing partial results — part of the search index was unavailable.
        </p>
      ) : null}

      {results && results.results.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">No results for “{query}”</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {/*
              Honest about the second reason, which people rarely consider: accounts can opt out of
              being found, and posts are only searchable by people allowed to see them.
            */}
            Try a different spelling or fewer words. Some accounts choose not to be findable, and
            posts only appear to people who can see them.
          </p>
        </div>
      ) : null}

      {results && results.results.length > 0 ? (
        <ul className="nx-card divide-y divide-border">
          {results.results.map((hit) => (
            <li key={`${hit.type}-${hit.id}`}>
              <SearchRow hit={hit} />
            </li>
          ))}
        </ul>
      ) : null}

      {results?.hasMore ? (
        // `hasMore` is a fact (the server over-fetches by one), but there is no page-two control: the
        // search endpoints return `nextCursor` and accept no cursor parameter yet, so a "More" button
        // would have nowhere to send it. Stated rather than faked. Tracked in TODO.md.
        <p className="pb-24 text-center text-xs text-text-subtle">
          More results exist. Paging through them is not built yet — narrow the query for now.
        </p>
      ) : null}
    </div>
  );
}

/** One result row, shaped by its type. */
function SearchRow({ hit }: { hit: SearchHit }) {
  if (hit.type === 'USER') {
    const name = hit.title ?? hit.handle ?? 'Account';
    return (
      <Link
        href={`/u/${hit.handle}`}
        className="nx-focusable flex items-center gap-12 p-12 hover:bg-surface-hover"
      >
        <Avatar displayName={name} size="md" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-6 text-sm font-semibold text-text">
            <span className="truncate">{name}</span>
            {hit.verified ? (
              <span
                title="Verified account"
                className="shrink-0 rounded-full bg-accent px-6 text-2xs font-semibold text-text-on-accent"
              >
                <span aria-hidden="true">✓</span>
                <span className="sr-only">Verified account</span>
              </span>
            ) : null}
          </p>
          <p className="truncate text-xs text-text-muted">@{hit.handle}</p>
          {hit.snippet ? (
            <p className="mt-2 line-clamp-2 text-xs text-text-muted">{hit.snippet}</p>
          ) : null}
        </div>
      </Link>
    );
  }

  if (hit.type === 'HASHTAG') {
    return (
      <Link
        href={`/search?q=${encodeURIComponent(hit.title ?? '')}&tab=posts`}
        className="nx-focusable flex items-center justify-between gap-8 p-12 hover:bg-surface-hover"
      >
        <span className="truncate text-sm font-medium text-accent-text">{hit.title}</span>
        <span className="shrink-0 text-xs text-text-muted">
          {compactCount(hit.popularity)} posts
        </span>
      </Link>
    );
  }

  if (hit.type === 'POST') {
    return (
      <Link href={`/p/${hit.id}`} className="nx-focusable block p-12 hover:bg-surface-hover">
        <p className="line-clamp-3 text-sm text-text">{hit.snippet ?? '(no preview)'}</p>
        <p className="mt-4 text-xs text-text-muted">Post</p>
      </Link>
    );
  }

  /*
   * PAGE and EVENT are declared in the Hit type and can in principle be returned by the index, but neither has a
   * Java module, so nothing writes those documents and nothing here can link to them. They render as text rather
   * than as a link to a 404.
   *
   * Not dropped: a result the server found and the client silently hides is worse, because the person searching
   * concludes the thing does not exist.
   *
   * COMMUNITY is a different case now that `/c/[slug]` exists — but it is still not linkable from here, because a
   * `SearchHit` carries an `id` and no slug, and the community page routes on the slug. Community search has its
   * own endpoint (`/api/v1/communities/search`) which returns whole `CommunityView`s including the slug, and
   * `/communities` uses it. So the honest thing is to point people at that rather than fabricate a link. Recorded
   * in TODO.md: universal search does not index communities at all today, so this branch is currently unreachable
   * for that type.
   */
  if (hit.type === 'COMMUNITY') {
    return (
      <Link
        href={`/communities?q=${encodeURIComponent(hit.title ?? '')}`}
        className="nx-focusable block p-12 hover:bg-surface-hover"
      >
        <p className="text-sm text-text">{hit.title ?? 'Community'}</p>
        {hit.snippet ? (
          <p className="mt-2 line-clamp-2 text-xs text-text-muted">{hit.snippet}</p>
        ) : null}
        <p className="mt-4 text-xs text-text-subtle">Community — search communities</p>
      </Link>
    );
  }

  return (
    <div className="p-12">
      <p className="text-sm text-text">{hit.title ?? hit.snippet ?? 'Result'}</p>
      <p className="mt-4 text-xs text-text-subtle">
        {hit.type === 'PAGE' ? 'Page' : 'Event'} — not browsable yet
      </p>
    </div>
  );
}
