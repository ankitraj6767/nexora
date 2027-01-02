import Link from 'next/link';
import type { Metadata } from 'next';
import {
  ONBOARDING_PEOPLE_PATH,
  readSearchOrigin,
  searchPath,
  type SearchOrigin,
} from '@/lib/search-origin';
import { api, ApiError } from '@/lib/api';
import { readSearchParams, type RawSearchParams, type SearchParams } from '@/lib/search-params';
import type {
  CommunityView,
  EventView,
  Page,
  PageView,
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
import { RecentHistory } from './ClearHistory';
import { currentSearchOwner, loadOwnRecentSearches, ownSearchScope } from './search-recent';
import { resolveSearchHitVisibility, type SearchCommunity } from './search-hit-visibility';
import { SearchResultClicks, TrackEvent } from '@/app/_analytics/TrackEvent';
import { isUuid } from '@/lib/analytics/catalogue';
import { EventCard } from '../events/EventCard';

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
 * author. Communities, Pages and Events are their own modules' searches (`/communities/search`,
 * `/pages/search`, `/events/search`), each returning whole views through that module's own gate — for events
 * that is `EventGate`, so a community or invite-only event is found only by somebody entitled to it. Fetching
 * everything and filtering in the browser would collapse correct queries into one wrong one.
 *
 * <h2>Videos and Creators are narrowed searches, not new indexes</h2>
 * `/search/videos` is post search restricted to posts carrying a video, which includes short videos through
 * their companion post — same audience pre-filter, same per-post gate, and each hit is a `POST` hit whose
 * `mediaKind` says `VIDEO` or `SHORT_VIDEO`. `/search/creators` is people search restricted to creator and
 * business accounts, with the same `PROFILE_SEARCHABILITY` and block checks.
 *
 * <h2>Filters are server-side and live in the URL</h2>
 * Posts and Videos take `since`/`until` (a UTC calendar day; `until` includes that whole day), `sort`
 * (`relevant` | `recent`) and, for Posts, a media filter; Events take `upcoming=false` to include past events.
 * They are query parameters, so a filtered search is a link that can be shared or reloaded, and the filter bar
 * is a plain GET form that works before any script loads. The server validates them and a bad value is an
 * error the page shows, not a silently ignored filter.
 *
 * <h2>Paging</h2>
 * Posts, Videos and Events return a signed `nextCursor` bound to this viewer, the query and every filter, so
 * "More results" passes it through untouched; changing a filter starts again from the first page. People, tags
 * and Top retain bounded legacy results; People and Creators may instead opt into stable snapshot paging.
 * Pages are not appended: each "More results" is the next page, with a link back to the first.
 *
 * A community hit from a universal index must pass its current shell read before UI/count/analytics,
 * never publish a stale raw title when the shell is denied or unavailable.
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

type TabKey =
  | 'all'
  | 'people'
  | 'creators'
  | 'posts'
  | 'videos'
  | 'events'
  | 'tags'
  | 'communities'
  | 'pages';

const TABS = [
  { key: 'all', label: 'search.top', path: '/api/v1/search' },
  { key: 'people', label: 'search.people', path: '/api/v1/search/users' },
  { key: 'creators', label: 'search.creators', path: '/api/v1/search/creators' },
  { key: 'posts', label: 'search.posts', path: '/api/v1/search/posts' },
  { key: 'videos', label: 'search.videos', path: '/api/v1/search/videos' },
  { key: 'events', label: 'search.events', path: '/api/v1/events/search' },
  { key: 'tags', label: 'search.tags', path: '/api/v1/search/hashtags' },
  { key: 'communities', label: 'search.communities', path: '/api/v1/communities/search' },
  { key: 'pages', label: 'search.pages', path: '/api/v1/pages/search' },
] as const satisfies readonly { key: TabKey; label: MessageKey; path: string }[];

const PAGE_SIZE = 25;

type Outcome =
  | { kind: 'hits'; results: SearchResults; communities: Map<string, SearchCommunity> }
  | { kind: 'communities'; items: CommunityView[] }
  | { kind: 'pages'; items: PageView[] }
  | { kind: 'events'; page: Page<EventView> };

/**
 * The filters as the URL carries them, blanks dropped. Values are passed to the server as typed — it validates
 * them — except the closed choices. Account filters are checked explicitly before a People/Creators read.
 */
interface Filters {
  since?: string;
  until?: string;
  media?: 'with' | 'without';
  sort?: 'relevant' | 'recent';
  /** Events only: `false` includes past events. */
  upcoming?: 'false';
  /** People and Creators only: verified=true restricts; false/absent are unrestricted. */
  verified?: 'true';
  kind?: 'creator' | 'business';
}

function readFilters(params: SearchParams): Filters {
  const text = (value: string | undefined) => {
    const trimmed = value?.trim();
    return trimmed?.length ? trimmed : undefined;
  };
  const kind = text(params.kind)?.toLowerCase();
  return {
    since: text(params.since),
    until: text(params.until),
    media: params.media === 'with' || params.media === 'without' ? params.media : undefined,
    sort: params.sort === 'recent' || params.sort === 'relevant' ? params.sort : undefined,
    upcoming: params.upcoming === 'false' ? 'false' : undefined,
    verified: params.verified === 'true' ? 'true' : undefined,
    kind: kind === 'creator' || kind === 'business' ? kind : undefined,
  };
}

/** Which filters a tab understands. Carried across tab switches only where the target understands them. */
function filtersFor(tab: TabKey, filters: Filters): Filters {
  if (tab === 'posts') {
    return { since: filters.since, until: filters.until, media: filters.media, sort: filters.sort };
  }
  if (tab === 'videos') {
    return { since: filters.since, until: filters.until, sort: filters.sort };
  }
  if (tab === 'events') {
    return { upcoming: filters.upcoming };
  }
  if (tab === 'people' || tab === 'creators') {
    return { verified: filters.verified, kind: filters.kind };
  }
  return {};
}

/** A `/search` link for this query, tab, filters and (optionally) a page cursor. */
function searchHref(
  query: string,
  tab: TabKey,
  filters: Filters,
  origin?: SearchOrigin,
  cursor?: string | null,
): string {
  const params = new URLSearchParams({ q: query, tab });
  const own = filtersFor(tab, filters);
  for (const key of ['since', 'until', 'media', 'sort', 'upcoming', 'verified', 'kind'] as const) {
    const value = own[key];
    if (value) {
      params.set(key, value);
    }
  }
  if (cursor) {
    params.set(tab === 'people' || tab === 'creators' ? 'peopleCursor' : 'cursor', cursor);
  }
  return searchPath(params, origin);
}

/** The API query string for a tab: the text, page size, cursor and the filters that tab takes. */
function apiQuery(
  query: string,
  tab: TabKey,
  filters: Filters,
  cursor: string | undefined,
): string {
  const params = new URLSearchParams({ q: query, limit: String(PAGE_SIZE) });
  const own = filtersFor(tab, filters);
  if (own.since) params.set('since', own.since);
  if (own.until) params.set('until', own.until);
  if (own.media) params.set('hasMedia', own.media === 'with' ? 'true' : 'false');
  if (own.sort) params.set('sort', own.sort);
  if (own.upcoming) params.set('upcoming', own.upcoming);
  if (own.verified) params.set('verified', own.verified);
  if (own.kind) params.set('kind', own.kind);
  // The caller has already separated generic and People-specific browser cursors.
  if (cursor) {
    params.set('cursor', cursor);
  }
  return params.toString();
}

type PeopleContinuation = 'MORE' | 'EXHAUSTED' | 'RETAINED_LIMIT';
interface PeopleSearchPage {
  results: SearchHit[];
  nextCursor: string | null;
  continuation: PeopleContinuation;
}

function peopleCursor(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** The native snapshot is a distinct receipt, not a legacy result envelope or inferred total. */
function exactPeoplePage(
  value: unknown,
  current: string | undefined,
  filters: Filters,
  creators: boolean,
): value is PeopleSearchPage {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<PeopleSearchPage>;
  if (!Array.isArray(page.results) || page.results.length > PAGE_SIZE) return false;
  const ids = new Set<string>();
  for (const hit of page.results) {
    if (
      hit?.type !== 'USER' ||
      !isUuid(hit.id) ||
      ids.has(hit.id.toLowerCase()) ||
      typeof hit.handle !== 'string' ||
      !/^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/.test(hit.handle) ||
      (hit.title != null && typeof hit.title !== 'string') ||
      (hit.snippet != null && typeof hit.snippet !== 'string') ||
      typeof hit.verified !== 'boolean' ||
      (filters.verified === 'true' && hit.verified !== true) ||
      (filters.kind !== undefined && hit.accountKind !== filters.kind.toUpperCase()) ||
      (creators && hit.accountKind !== 'CREATOR' && hit.accountKind !== 'BUSINESS') ||
      !Number.isSafeInteger(hit.popularity) ||
      hit.popularity < 0 ||
      !Array.isArray(hit.matchedTerms) ||
      !hit.matchedTerms.every((term) => typeof term === 'string') ||
      hit.mediaKind != null ||
      (hit.accountKind != null && !['CREATOR', 'BUSINESS'].includes(hit.accountKind))
    )
      return false;
    ids.add(hit.id.toLowerCase());
  }
  return page.continuation === 'MORE'
    ? peopleCursor(page.nextCursor) && page.nextCursor !== current
    : (page.continuation === 'EXHAUSTED' || page.continuation === 'RETAINED_LIMIT') &&
        page.nextCursor === null;
}

async function peoplePagingAvailable(): Promise<boolean> {
  const value = await api<unknown>('/api/v1/meta/config', {
    anonymous: true,
    cache: 'no-store',
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Unavailable search capability');
  const capabilities = (value as { capabilities?: unknown }).capabilities;
  if (capabilities === undefined) return false;
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities))
    throw new Error('Unavailable search capability');
  const flag = (capabilities as { peopleSearchContinuation?: unknown }).peopleSearchContinuation;
  if (flag === undefined || flag === false) return false;
  if (flag === true) return true;
  throw new Error('Unavailable search capability');
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const raw = await searchParams;
  const origin = readSearchOrigin(raw.from);
  const params = readSearchParams(raw);
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);
  if (!params) {
    return (
      <div className="space-y-16">
        <h1 className="sr-only">{t('search.title')}</h1>
        {origin ? <BackToOnboarding t={t} /> : null}
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{t('search.repeatedSettings')}</p>
          <a href={searchPath(new URLSearchParams(), origin)} className="nx-btn-secondary mt-16">
            {t('search.startOver')}
          </a>
        </div>
      </div>
    );
  }
  const { q, tab } = params;
  const query = (q ?? '').trim();
  const active = TABS.find((candidate) => candidate.key === tab) ?? TABS[0];
  const peopleTab = active.key === 'people' || active.key === 'creators';
  const parsedFilters = readFilters(params);
  // A stale account filter from an incompatible tab must not silently become active on a later tab switch.
  const filters = peopleTab
    ? parsedFilters
    : { ...parsedFilters, verified: undefined, kind: undefined };
  const invalidPeopleFilters =
    peopleTab &&
    ((params.verified !== undefined && !['', 'true', 'false'].includes(params.verified)) ||
      (Boolean(params.kind?.trim()) && !filters.kind));
  const pageable = active.key === 'posts' || active.key === 'videos' || active.key === 'events';
  const rawCursor = params.cursor?.trim();
  const currentPeopleCursor = params.peopleCursor;
  const invalidPeopleCursor =
    currentPeopleCursor !== undefined &&
    (!peopleTab || !query || params.cursor !== undefined || !peopleCursor(currentPeopleCursor));
  const cursor = peopleTab ? currentPeopleCursor : pageable && rawCursor ? rawCursor : undefined;
  if (invalidPeopleCursor) {
    return (
      <div className="space-y-16">
        <h1 className="sr-only">{t('search.title')}</h1>
        {origin ? <BackToOnboarding t={t} /> : null}
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{t('search.peopleCursorInvalid')}</p>
          <a
            href={searchHref(query, active.key, filters, origin)}
            className="nx-btn-secondary mt-16"
          >
            {t('search.firstPage')}
          </a>
        </div>
      </div>
    );
  }

  // No query: the discovery surface. Recent searches and trending, both allowed to fail alone.
  if (query === '') {
    const [recent, trending] = await Promise.all([
      loadOwnRecentSearches(),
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

        {origin ? <BackToOnboarding t={t} /> : null}
        <SearchBox
          key={JSON.stringify([query, active.key, origin])}
          initialQuery=""
          tab={active.key}
          origin={origin}
        />

        {recent.kind === 'ready' ? (
          <RecentHistory
            owner={recent.owner}
            reviewHref={searchPath(new URLSearchParams(), origin)}
            hasRows={recent.items.length > 0}
          >
            <ul className="nx-card divide-y divide-border">
              {recent.items.map((entry) => (
                <li key={entry.query}>
                  <Link
                    href={searchPath(new URLSearchParams({ q: entry.query }), origin)}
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
          </RecentHistory>
        ) : (
          <section aria-labelledby="recent-heading" className="space-y-8">
            <h2 id="recent-heading" className="text-base font-semibold">
              {t('search.recent')}
            </h2>
            <div role="alert" className="nx-card space-y-8 p-16 text-sm text-text">
              <p>{t('search.historyUnavailable')}</p>
              <a href={searchPath(new URLSearchParams(), origin)} className="nx-btn-secondary">
                {t('search.reviewHistory')}
              </a>
            </div>
          </section>
        )}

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
                    href={
                      tagHref(term.term) ??
                      searchPath(new URLSearchParams({ q: term.term }), origin)
                    }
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
  let versionedPeople = peopleTab && currentPeopleCursor !== undefined;
  let peopleContinuation: PeopleContinuation | null = null;
  let restartPeople = false;
  const apiParams = apiQuery(query, active.key, filters, cursor);
  try {
    if (invalidPeopleFilters) throw new Error(t('search.invalidPeopleFilters'));
    // This signed-in surface requires exact current actor proof before any result query.
    // Native gates, not an anonymous fallback, remain the source of visibility.
    if (!(await currentSearchOwner())) throw new Error(t('search.failed'));
    if (peopleTab && !versionedPeople) {
      try {
        versionedPeople = await peoplePagingAvailable();
      } catch {
        throw new Error(t('search.failed'));
      }
    }
    if (versionedPeople) {
      versionedPeople = true;
      const route =
        active.key === 'people' ? '/api/v1/search/users/page' : '/api/v1/search/creators/page';
      const page = await api<unknown>(`${route}?${apiParams}`, ownSearchScope);
      if (!exactPeoplePage(page, currentPeopleCursor, filters, active.key === 'creators'))
        throw new Error(t('search.failed'));
      peopleContinuation = page.continuation;
      outcome = {
        kind: 'hits',
        results: {
          results: page.results,
          hasMore: page.continuation === 'MORE',
          degraded: false,
          ...(page.nextCursor !== null ? { nextCursor: page.nextCursor } : {}),
        },
        communities: new Map(),
      };
    } else if (active.key === 'communities') {
      outcome = {
        kind: 'communities',
        items: await api<CommunityView[]>(`${active.path}?${apiParams}`, ownSearchScope),
      };
    } else if (active.key === 'pages') {
      outcome = {
        kind: 'pages',
        items: await api<PageView[]>(`${active.path}?${apiParams}`, ownSearchScope),
      };
    } else if (active.key === 'events') {
      outcome = {
        kind: 'events',
        page: await api<Page<EventView>>(`${active.path}?${apiParams}`, ownSearchScope),
      };
    } else {
      const results = await api<SearchResults>(`${active.path}?${apiParams}`, ownSearchScope);
      outcome = { kind: 'hits', ...(await resolveSearchHitVisibility(results)) };
    }
  } catch (caught) {
    restartPeople =
      versionedPeople &&
      caught instanceof ApiError &&
      caught.status === 400 &&
      caught.code === 'INVALID_CURSOR';
    error = restartPeople
      ? t('search.peopleCursorInvalid')
      : caught instanceof Error
        ? caught.message
        : t('search.failed');
  }

  const resultCount =
    outcome === null
      ? 0
      : outcome.kind === 'hits'
        ? outcome.results.results.length
        : outcome.kind === 'events'
          ? outcome.page.items.length
          : outcome.items.length;
  const empty =
    outcome !== null && resultCount === 0 && !(outcome.kind === 'hits' && outcome.results.degraded);
  // A signed continuation from a cursor-paged surface; null everywhere else and at the end.
  const nextCursor =
    peopleTab && !versionedPeople
      ? null
      : outcome?.kind === 'hits'
        ? (outcome.results.nextCursor ?? null)
        : outcome?.kind === 'events'
          ? (outcome.page.nextCursor ?? null)
          : null;

  // A deliberate document navigation makes same-position retry a fresh GET, never a cached RSC transition.
  const PagingLink = peopleTab ? 'a' : Link;
  return (
    <div className="space-y-16">
      <h1 className="sr-only">{t('search.resultsFor', { query })}</h1>

      {origin ? <BackToOnboarding t={t} /> : null}
      <SearchBox
        key={JSON.stringify([query, active.key, origin])}
        initialQuery={query}
        tab={active.key}
        origin={origin}
      />

      {outcome && !cursor ? (
        // The query's length and the result count, never the query. Only the first page: paging through
        // results is not a new search, which is also how the server's own history treats it.
        <TrackEvent
          name="search_performed"
          properties={{
            queryLength: Array.from(query).length,
            type: active.key.toUpperCase(),
            resultCount,
          }}
          onceKey={`${active.key}:${query}:${JSON.stringify(filtersFor(active.key, filters))}`}
        />
      ) : null}

      <nav
        aria-label={t('search.filters')}
        className="flex gap-4 overflow-x-auto border-b border-border"
      >
        {/* Match the native GET filters: switching result types commits a full search document,
            independent of any in-flight client-side search transition. */}
        {TABS.map((candidate) => {
          const isActive = candidate.key === active.key;
          return (
            <a
              key={candidate.key}
              href={searchHref(query, candidate.key, filters, origin)}
              aria-current={isActive ? 'page' : undefined}
              className={`nx-focusable -mb-1 flex min-h-tap shrink-0 items-center rounded-t-md border-b-2 px-16 text-sm font-medium transition-colors duration-fast ${
                isActive
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {t(candidate.label)}
            </a>
          );
        })}
      </nav>

      {active.key === 'posts' || active.key === 'videos' ? (
        <PostFilterBar query={query} tab={active.key} filters={filters} origin={origin} t={t} />
      ) : null}

      {active.key === 'people' || active.key === 'creators' ? (
        <PeopleFilterBar query={query} tab={active.key} filters={filters} origin={origin} t={t} />
      ) : null}

      {active.key === 'events' ? (
        <EventsWhen query={query} filters={filters} origin={origin} t={t} />
      ) : null}

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <div className="mt-16 flex flex-wrap justify-center gap-8">
            {restartPeople ? (
              <a href={searchHref(query, active.key, filters, origin)} className="nx-btn-secondary">
                {t('search.firstPage')}
              </a>
            ) : !invalidPeopleFilters ? (
              <PagingLink
                href={searchHref(query, active.key, filters, origin, cursor)}
                className="nx-btn-secondary"
              >
                {t('common.retry')}
              </PagingLink>
            ) : null}
            {!restartPeople &&
            (invalidPeopleFilters || hasActiveFilters(active.key, filters) || cursor) ? (
              // A rejected filter or an expired page link retries into the same error; this is the way out.
              <PagingLink
                href={searchHref(query, active.key, {}, origin)}
                className="nx-btn-secondary"
              >
                {t('search.clearFilters')}
              </PagingLink>
            ) : null}
          </div>
        </div>
      ) : null}

      {outcome?.kind === 'hits' && outcome.results.degraded ? (
        // Surfaced rather than swallowed: the server tells us the index was incomplete.
        <p className="nx-card p-12 text-xs text-warning">{t('search.partial')}</p>
      ) : null}

      {peopleContinuation === 'RETAINED_LIMIT' ? (
        <p className="nx-card p-12 text-sm text-text-muted">{t('search.peopleRetainedLimit')}</p>
      ) : null}
      {versionedPeople && empty && nextCursor ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t('search.peoplePageEmpty')}
        </p>
      ) : null}
      {empty && !cursor && !nextCursor && peopleContinuation !== 'RETAINED_LIMIT' ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('search.noResults', { query })}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('search.noResultsBody')}
          </p>
        </div>
      ) : null}

      {empty && cursor && !nextCursor && peopleContinuation !== 'RETAINED_LIMIT' ? (
        // A later page can come back empty when everything past the last one was withheld by the gate.
        <p className="nx-card p-24 text-center text-sm text-text-muted">{t('common.endOfList')}</p>
      ) : null}

      {outcome?.kind === 'events' && outcome.page.items.length > 0 ? (
        <SearchResultClicks>
          <ul className="nx-card divide-y divide-border">
            {outcome.page.items.map((event, position) => (
              <li
                key={event.id}
                data-track-id={event.id}
                data-track-type="EVENT"
                data-track-position={position}
              >
                <EventCard event={event} />
              </li>
            ))}
          </ul>
        </SearchResultClicks>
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

      {nextCursor || (cursor && (!versionedPeople || (!restartPeople && !error))) ? (
        // The cursor is signed and bound to this viewer, query and filter set, so it is passed through
        // untouched. End of results is `nextCursor == null`, never a short page: the gate drops rows after the
        // window is cut, so a page can hold fewer results than it fetched and still have more behind it.
        <nav
          aria-label={t('search.pagination')}
          className="flex flex-wrap justify-center gap-8 pb-24"
        >
          {cursor ? (
            <PagingLink
              href={searchHref(query, active.key, filters, origin)}
              className="nx-btn-secondary"
            >
              {t('search.firstPage')}
            </PagingLink>
          ) : null}
          {nextCursor ? (
            <PagingLink
              href={searchHref(query, active.key, filters, origin, nextCursor)}
              className="nx-btn-secondary"
            >
              {t('search.moreResults')}
            </PagingLink>
          ) : null}
        </nav>
      ) : outcome?.kind === 'hits' && outcome.results.hasMore ? (
        // Bounded legacy People/Creators, tags and Top have no usable continuation. More may exist.
        <p className="pb-24 text-center text-xs text-text-subtle">{t('search.moreExist')}</p>
      ) : null}
    </div>
  );
}

function BackToOnboarding({ t }: { t: Translator }) {
  return (
    <Link href={ONBOARDING_PEOPLE_PATH} className="nx-btn-secondary">
      {t('search.backToOnboarding')}
    </Link>
  );
}

function hasActiveFilters(tab: TabKey, filters: Filters): boolean {
  return Object.values(filtersFor(tab, filters)).some(Boolean);
}

/**
 * The Posts and Videos filter bar: a plain GET form back to `/search`, so it works without script and the
 * result is a link. Dates are `<input type="date">`, which submits the `YYYY-MM-DD` the API takes; the server
 * reads `until` as including that whole day. Submitting drops any cursor, since a new filter is a new search.
 */
function PostFilterBar({
  query,
  tab,
  filters,
  origin,
  t,
}: {
  query: string;
  tab: 'posts' | 'videos';
  filters: Filters;
  origin?: SearchOrigin;
  t: Translator;
}) {
  const own = filtersFor(tab, filters);
  // A hand-typed instant in the URL is still applied by the server; the date input can only show a date.
  const asDate = (value: string | undefined) =>
    value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  const field = 'flex min-w-0 flex-col gap-4 text-xs font-medium text-text-muted';
  return (
    <form
      method="get"
      action="/search"
      aria-label={t('search.filterBar')}
      className="nx-card flex flex-wrap items-end gap-12 p-12"
    >
      {origin ? <input type="hidden" name="from" value={origin} /> : null}
      <input type="hidden" name="q" value={query} />
      <input type="hidden" name="tab" value={tab} />
      <label className={field}>
        {t('search.filterFrom')}
        <input
          type="date"
          name="since"
          defaultValue={asDate(own.since)}
          className="nx-input min-h-tap"
        />
      </label>
      <label className={field}>
        {t('search.filterTo')}
        <input
          type="date"
          name="until"
          defaultValue={asDate(own.until)}
          className="nx-input min-h-tap"
        />
      </label>
      {tab === 'posts' ? (
        <label className={field}>
          {t('search.filterMedia')}
          <select name="media" defaultValue={own.media ?? ''} className="nx-input min-h-tap">
            <option value="">{t('search.mediaAny')}</option>
            <option value="with">{t('search.mediaWith')}</option>
            <option value="without">{t('search.mediaWithout')}</option>
          </select>
        </label>
      ) : null}
      <label className={field}>
        {t('search.sortLabel')}
        <select name="sort" defaultValue={own.sort ?? 'relevant'} className="nx-input min-h-tap">
          <option value="relevant">{t('search.sortRelevant')}</option>
          <option value="recent">{t('search.sortRecent')}</option>
        </select>
      </label>
      <div className="flex items-center gap-8">
        <button type="submit" className="nx-btn-primary min-h-tap px-16">
          {t('search.applyFilters')}
        </button>
        {hasActiveFilters(tab, filters) ? (
          <Link
            href={searchHref(query, tab, {}, origin)}
            className="nx-focusable flex min-h-tap items-center px-8 text-sm text-accent-text"
          >
            {t('search.clearFilters')}
          </Link>
        ) : null}
      </div>
    </form>
  );
}

/** Existing server-side People/Creator filters. The GET form starts a new bounded result query. */
function PeopleFilterBar({
  query,
  tab,
  filters,
  origin,
  t,
}: {
  query: string;
  tab: 'people' | 'creators';
  filters: Filters;
  origin?: SearchOrigin;
  t: Translator;
}) {
  const own = filtersFor(tab, filters);
  return (
    <form
      method="get"
      action="/search"
      aria-label={t('search.filterBar')}
      className="nx-card flex flex-wrap items-end gap-12 p-12"
    >
      {origin ? <input type="hidden" name="from" value={origin} /> : null}
      <input type="hidden" name="q" value={query} />
      <input type="hidden" name="tab" value={tab} />
      <label className="flex min-w-0 flex-col gap-4 text-xs font-medium text-text-muted">
        <span>{t('search.filterAccountKind')}</span>
        <select
          name="kind"
          aria-label={t('search.filterAccountKind')}
          defaultValue={own.kind ?? ''}
          className="nx-input min-h-tap"
        >
          <option value="">
            {t(tab === 'people' ? 'search.kindAnyPeople' : 'search.kindAnyProfessional')}
          </option>
          <option value="creator">{t('search.creatorLabel')}</option>
          <option value="business">{t('search.businessLabel')}</option>
        </select>
      </label>
      <label className="flex min-h-tap items-center gap-8 text-sm text-text">
        <input
          type="checkbox"
          name="verified"
          value="true"
          defaultChecked={own.verified === 'true'}
        />
        {t('search.verifiedOnly')}
      </label>
      <div className="flex items-center gap-8">
        <button type="submit" className="nx-btn-primary min-h-tap px-16">
          {t('search.applyFilters')}
        </button>
        {hasActiveFilters(tab, filters) ? (
          <Link
            href={searchHref(query, tab, {}, origin)}
            className="nx-focusable flex min-h-tap items-center px-8 text-sm text-accent-text"
          >
            {t('search.clearFilters')}
          </Link>
        ) : null}
      </div>
    </form>
  );
}

/** Upcoming (the default, soonest first) or all events including past ones (most recent first). */
function EventsWhen({
  query,
  filters,
  origin,
  t,
}: {
  query: string;
  filters: Filters;
  origin?: SearchOrigin;
  t: Translator;
}) {
  const includePast = filters.upcoming === 'false';
  const options = [
    { key: 'upcoming', label: t('search.upcomingOnly'), active: !includePast, filters: {} },
    {
      key: 'past',
      label: t('search.includePast'),
      active: includePast,
      filters: { upcoming: 'false' as const },
    },
  ];
  return (
    <nav aria-label={t('search.eventsWhen')} className="flex flex-wrap gap-8">
      {options.map((option) => (
        <Link
          key={option.key}
          href={searchHref(query, 'events', option.filters, origin)}
          aria-current={option.active ? 'true' : undefined}
          className={`nx-focusable flex min-h-tap items-center rounded-full border px-16 text-sm font-medium ${
            option.active
              ? 'border-accent bg-accent text-text-on-accent'
              : 'border-border text-text-muted hover:text-text'
          }`}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

function CommunityRow({ community }: { community: SearchCommunity }) {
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
  community: SearchCommunity | undefined;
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
          <p className="truncate text-xs text-text-muted">
            @{hit.handle}
            {hit.accountKind === 'CREATOR'
              ? ` · ${t('search.creatorLabel')}`
              : hit.accountKind === 'BUSINESS'
                ? ` · ${t('search.businessLabel')}`
                : ''}
          </p>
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
        <p className="mt-4 text-xs text-text-muted">
          {hit.mediaKind === 'SHORT_VIDEO'
            ? t('search.shortVideoLabel')
            : hit.mediaKind === 'VIDEO'
              ? t('search.videoLabel')
              : t('search.postLabel')}
        </p>
      </Link>
    );
  }

  // Only the independently verified current community shell can render here.
  if (hit.type === 'COMMUNITY') return community ? <CommunityRow community={community} /> : null;
  return null;
}
