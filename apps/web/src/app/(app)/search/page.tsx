import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type {
  CommunityView,
  PageView,
  RecentSearch,
  SearchHit,
  SearchResults,
  Trending,
} from '@/lib/types';
import { compactCount, relativeTime } from '@/lib/format';
import { memberCountLabel } from '@/lib/communities';
import { tagHref, tagPath } from '@/lib/hashtags';
import { getFormatLocale, getT } from '@/i18n/server';
import type { MessageKey, Translator } from '@/i18n/translate';
import { Avatar } from '../Avatar';
import { SearchBox } from './SearchBox';
import { ClearHistory } from './ClearHistory';
import { SearchResultClicks, TrackEvent } from '@/app/_analytics/TrackEvent';
import { isUuid } from '@/lib/analytics/catalogue';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('search.title'),
    // The query is in the URL, so this page must never be indexed: a crawled search URL would publish
    // whatever somebody typed.
    robots: { index: false, follow: false },
  };
}

/**
 * Search.
 *
 * <h2>Tabs map to endpoints, not to client-side filters</h2>
 * `/search`, `/search/users`, `/search/posts` and `/search/hashtags` are four different queries with four
 * different gates — post search pre-filters the index to non-private audiences, people search applies
 * `PROFILE_SEARCHABILITY` per candidate, and hashtag search is ungated because a hashtag document has no
 * author. Communities and Pages are their own modules' searches (`/communities/search`, `/pages/search`),
 * each returning whole views through that module's own gate. Fetching everything and filtering in the browser
 * would collapse correct queries into one wrong one.
 *
 * <h2>Which tabs exist</h2>
 * Universal search declares `COMMUNITY`, `PAGE` and `EVENT` hit types, but its indexer only writes posts,
 * people and hashtags today. So Communities and Pages get tabs because their modules have search endpoints;
 * Events and Videos do not, because nothing can search them — a tab that always said "no results" would be a
 * lie about the content rather than about the query. Any `PAGE`/`EVENT`/`COMMUNITY` hit the universal index
 * does return is rendered and linked (see `SearchRow`), rather than being shown as unbrowsable text.
 *
 * <h2>No result count</h2>
 * The API deliberately omits a total, because the number of index matches is not the number of results
 * the viewer may see. This page does not compute one either.
 *
 * <h2>Empty query is a real state, not an error</h2>
 * With no query this shows recent searches and trending, which is the useful thing to put there. It is
 * also where the history controls live, because a search history is among the most sensitive things the
 * product stores and erasing it must not require erasing the account.
 */

type TabKey = 'all' | 'people' | 'posts' | 'tags' | 'communities' | 'pages';

const TABS = [
  { key: 'all', label: 'search.top', path: '/api/v1/search' },
  { key: 'people', label: 'search.people', path: '/api/v1/search/users' },
  { key: 'posts', label: 'search.posts', path: '/api/v1/search/posts' },
  { key: 'tags', label: 'search.tags', path: '/api/v1/search/hashtags' },
  { key: 'communities', label: 'search.communities', path: '/api/v1/communities/search' },
  { key: 'pages', label: 'search.pages', path: '/api/v1/pages/search' },
] as const satisfies readonly { key: TabKey; label: MessageKey; path: string }[];

type Outcome =
  | { kind: 'hits'; results: SearchResults; communities: Map<string, CommunityView> }
  | { kind: 'communities'; items: CommunityView[] }
  | { kind: 'pages'; items: PageView[] };

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; tab?: string }>;
}) {
  const { q, tab } = await searchParams;
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);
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
          Visually hidden, and present rather than omitted: without it the document outline starts at level
          two. A *visible* "Search" heading directly above a search box is redundant for everybody who can see
          the box, so it is announced and not drawn.
        */}
        <h1 className="sr-only">{t('search.title')}</h1>

        <SearchBox initialQuery="" tab={active.key} />

        {recent && recent.length > 0 ? (
          <section aria-labelledby="recent-heading" className="space-y-8">
            <div className="flex items-center justify-between">
              <h2 id="recent-heading" className="text-base font-semibold">
                {t('search.recent')}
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
                      {relativeTime(entry.searchedAt, locale)}
                    </time>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="trending-heading" className="space-y-8">
          <h2 id="trending-heading" className="text-base font-semibold">
            {t('search.trending')}
          </h2>

          {/*
            Three distinct states, and conflating any two of them would misinform: `computedAt` absent means the
            computation has never run; present with no terms means it ran and found nothing; otherwise terms.
          */}
          {!trending?.computedAt ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t('search.trendingUnavailable')}
            </p>
          ) : trending.terms.length === 0 ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t('search.nothingTrending')}
            </p>
          ) : (
            <ul className="nx-card divide-y divide-border">
              {trending.terms.map((term) => (
                <li key={term.term}>
                  <Link
                    href={tagHref(term.term) ?? `/search?q=${encodeURIComponent(term.term)}`}
                    className="nx-focusable flex min-h-tap items-center justify-between gap-8 px-12 hover:bg-surface-hover"
                  >
                    <span className="truncate text-sm font-medium text-text">{term.term}</span>
                    <span className="shrink-0 text-xs text-text-muted">
                      {compactCount(term.volume, locale)}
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

  let outcome: Outcome | null = null;
  let error: string | null = null;
  const encoded = encodeURIComponent(query);
  try {
    if (active.key === 'communities') {
      outcome = {
        kind: 'communities',
        items: await api<CommunityView[]>(`${active.path}?q=${encoded}&limit=25`),
      };
    } else if (active.key === 'pages') {
      outcome = {
        kind: 'pages',
        items: await api<PageView[]>(`${active.path}?q=${encoded}&limit=25`),
      };
    } else {
      const results = await api<SearchResults>(`${active.path}?q=${encoded}&limit=25`);
      // A community hit carries an id and no slug, and the community page routes on the slug — so the few
      // community hits are resolved through the community's own endpoint (which re-applies its gate). One read
      // per hit, bounded by the page size; a hit that does not resolve is dropped, which is what the gate says.
      const communityIds = results.results
        .filter((hit) => hit.type === 'COMMUNITY')
        .map((hit) => hit.id);
      const resolved = await Promise.all(
        communityIds.map((id) => api<CommunityView>(`/api/v1/communities/${id}`).catch(() => null)),
      );
      outcome = {
        kind: 'hits',
        results,
        communities: new Map(
          resolved
            .filter((community): community is CommunityView => community !== null)
            .map((community) => [community.id, community]),
        ),
      };
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : t('search.failed');
  }

  const empty =
    outcome !== null &&
    (outcome.kind === 'hits' ? outcome.results.results.length === 0 : outcome.items.length === 0);

  return (
    <div className="space-y-16">
      <h1 className="sr-only">{t('search.resultsFor', { query })}</h1>

      <SearchBox initialQuery={query} tab={active.key} />

      {outcome ? (
        // The query's length and the result count, never the query.
        <TrackEvent
          name="search_performed"
          properties={{
            queryLength: Array.from(query).length,
            type: active.key.toUpperCase(),
            resultCount:
              outcome.kind === 'hits' ? outcome.results.results.length : outcome.items.length,
          }}
          onceKey={`${active.key}:${query}`}
        />
      ) : null}

      <nav
        aria-label={t('search.filters')}
        className="flex gap-4 overflow-x-auto border-b border-border"
      >
        {TABS.map((candidate) => {
          const isActive = candidate.key === active.key;
          return (
            <Link
              key={candidate.key}
              href={`/search?q=${encoded}&tab=${candidate.key}`}
              aria-current={isActive ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap shrink-0 items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
                isActive
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {t(candidate.label)}
            </Link>
          );
        })}
      </nav>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href={`/search?q=${encoded}&tab=${active.key}`} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {outcome?.kind === 'hits' && outcome.results.degraded ? (
        // Surfaced rather than swallowed: the server tells us the index was incomplete.
        <p className="nx-card p-12 text-xs text-warning">{t('search.partial')}</p>
      ) : null}

      {empty ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('search.noResults', { query })}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('search.noResultsBody')}
          </p>
        </div>
      ) : null}

      {outcome?.kind === 'hits' && outcome.results.results.length > 0 ? (
        <SearchResultClicks>
          <ul className="nx-card divide-y divide-border">
            {outcome.results.results.map((hit, position) => (
              <li
                key={`${hit.type}-${hit.id}`}
                // Only an opaque id: a hashtag hit's id can be the tag itself, which is user content.
                data-track-id={isUuid(hit.id) ? hit.id : ''}
                data-track-type={hit.type}
                data-track-position={position}
              >
                <SearchRow
                  hit={hit}
                  t={t}
                  locale={locale}
                  community={outcome.communities.get(hit.id)}
                />
              </li>
            ))}
          </ul>
        </SearchResultClicks>
      ) : null}

      {outcome?.kind === 'communities' && outcome.items.length > 0 ? (
        <SearchResultClicks>
          <ul className="nx-card divide-y divide-border">
            {outcome.items.map((community, position) => (
              <li
                key={community.id}
                data-track-id={community.id}
                data-track-type="COMMUNITY"
                data-track-position={position}
              >
                <CommunityRow community={community} />
              </li>
            ))}
          </ul>
        </SearchResultClicks>
      ) : null}

      {outcome?.kind === 'pages' && outcome.items.length > 0 ? (
        <SearchResultClicks>
          <ul className="nx-card divide-y divide-border">
            {outcome.items.map((page, position) => (
              <li
                key={page.id}
                data-track-id={page.id}
                data-track-type="PAGE"
                data-track-position={position}
              >
                <Link
                  href={`/pages/${page.id}`}
                  className="nx-focusable flex items-center gap-12 p-12 hover:bg-surface-hover"
                >
                  <Avatar displayName={page.name} size="md" />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-6 text-sm font-semibold text-text">
                      <span className="truncate">{page.name}</span>
                      {page.verified ? (
                        <span className="text-accent" title={t('common.verifiedPage')}>
                          <span aria-hidden="true">✓</span>
                          <span className="sr-only">{t('common.verifiedPage')}</span>
                        </span>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-text-muted">
                      {page.category} · {t('common.followers', { count: page.followerCount })}
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </SearchResultClicks>
      ) : null}

      {outcome?.kind === 'hits' && outcome.results.hasMore ? (
        // `hasMore` is a fact (the server over-fetches by one), but the search endpoints return `nextCursor`
        // and accept no cursor parameter yet, so a "More" button would have nowhere to send it.
        <p className="pb-24 text-center text-xs text-text-subtle">{t('search.moreExist')}</p>
      ) : null}
    </div>
  );
}

function CommunityRow({ community }: { community: CommunityView }) {
  return (
    <Link
      href={`/c/${community.slug}`}
      className="nx-focusable flex items-center gap-12 p-12 hover:bg-surface-hover"
    >
      <Avatar displayName={community.name} size="md" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-text">{community.name}</p>
        <p className="truncate text-xs text-text-muted">
          @{community.slug} · {memberCountLabel(community.memberCount)}
        </p>
        {community.description ? (
          <p className="mt-2 line-clamp-2 text-xs text-text-muted">{community.description}</p>
        ) : null}
      </div>
    </Link>
  );
}

/** One result row, shaped by its type. */
function SearchRow({
  hit,
  t,
  locale,
  community,
}: {
  hit: SearchHit;
  t: Translator;
  locale: string;
  community: CommunityView | undefined;
}) {
  if (hit.type === 'USER') {
    const name = hit.title ?? hit.handle ?? t('search.account');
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
                title={t('common.verified')}
                className="shrink-0 rounded-full bg-accent px-6 text-2xs font-semibold text-text-on-accent"
              >
                <span aria-hidden="true">✓</span>
                <span className="sr-only">{t('common.verified')}</span>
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
    // To the tag's own page now that it exists, rather than to a posts search for the word.
    return (
      <Link
        href={tagPath(hit.title ?? '')}
        className="nx-focusable flex items-center justify-between gap-8 p-12 hover:bg-surface-hover"
      >
        <span className="truncate text-sm font-medium text-accent-text">
          #{(hit.title ?? '').replace(/^#/, '')}
        </span>
        <span className="shrink-0 text-xs text-text-muted">
          {t('common.posts', { count: hit.popularity }).replace(
            new Intl.NumberFormat(locale).format(hit.popularity),
            compactCount(hit.popularity, locale),
          )}
        </span>
      </Link>
    );
  }

  if (hit.type === 'POST') {
    return (
      <Link href={`/p/${hit.id}`} className="nx-focusable block p-12 hover:bg-surface-hover">
        <p className="line-clamp-3 text-sm text-text">{hit.snippet ?? t('search.noPreview')}</p>
        <p className="mt-4 text-xs text-text-muted">{t('search.postLabel')}</p>
      </Link>
    );
  }

  /*
   * PAGE, EVENT and COMMUNITY: declared hit types that the universal index does not write today (see the page
   * comment). When one does appear it is linked to its real route — `/pages/{id}` and `/e/{id}` take the id
   * the hit carries; a community needs its slug, resolved above through the community's own gated read.
   */
  if (hit.type === 'COMMUNITY') {
    return community ? (
      <CommunityRow community={community} />
    ) : (
      // Not resolvable for this viewer: the community's own gate said no, so it is named but not linked.
      <div className="p-12">
        <p className="text-sm text-text">{hit.title ?? t('search.communityLabel')}</p>
        <p className="mt-4 text-xs text-text-subtle">{t('search.communityLabel')}</p>
      </div>
    );
  }

  const href = hit.type === 'PAGE' ? `/pages/${hit.id}` : `/e/${hit.id}`;
  return (
    <Link href={href} className="nx-focusable block p-12 hover:bg-surface-hover">
      <p className="text-sm font-medium text-text">{hit.title ?? hit.snippet ?? ''}</p>
      {hit.title && hit.snippet ? (
        <p className="mt-2 line-clamp-2 text-xs text-text-muted">{hit.snippet}</p>
      ) : null}
      <p className="mt-4 text-xs text-text-subtle">
        {hit.type === 'PAGE' ? t('search.pageLabel') : t('search.eventLabel')}
      </p>
    </Link>
  );
}
