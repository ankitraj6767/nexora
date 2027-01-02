import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { CommunityView, Page } from '@/lib/types';
import { getT } from '@/i18n/server';
import { readCommunityInviteCount } from './community-invite-count';
import { CommunityInvitationLink } from './CommunityInvitationLink';
import { CommunityCard } from './CommunityCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav.communities') };
}

/**
 * Community discovery, search, and the caller's own communities.
 *
 * <h2>Three envelopes on one page, which is why each call says which it gets</h2>
 * `GET /communities` and `/communities/mine` return `Page<CommunityView>` (`items` + `nextCursor`), while
 * `/communities/search` returns a **bare array** with no pagination at all. That is not an inconsistency to
 * paper over: search results are ordered by relevance, and a cursor would imply a stable ordering a relevance
 * score does not have. So search shows one bounded set and says so, rather than offering a "more" button that
 * cannot work.
 *
 * <h2>Own memberships and discovery have independent native positions</h2>
 * The signed own-membership cursor is never passed to discovery, and vice versa. A short or empty own
 * page is not the end while the native continuation exists. The caller's own authorized role projection
 * is carried intact, including private communities.
 *
 * <h2>Discovery excludes private communities in SQL</h2>
 * Not filtered afterwards, so a page cannot come back silently short for that reason. It *can* still be short
 * for a different one — the projector skips a community the viewer may not know exists — which is why end-of-list
 * is decided by `nextCursor` and never by comparing length to the requested limit.
 */

const PAGE_SIZE = 20;
type MineResult =
  | { kind: 'ok'; page: Page<CommunityView> }
  | { kind: 'invalid' | 'denied' | 'unavailable' };
type MinePosition = string | string[] | undefined;
function opaqueMineCursor(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function directoryHref(
  cursor?: string,
  category?: string | string[],
  mineCursor?: MinePosition,
): string {
  const parts: string[] = [];
  if (cursor) parts.push(`cursor=${encodeURIComponent(cursor)}`);
  if (category !== undefined)
    for (const value of Array.isArray(category) ? category : [category])
      parts.push(`category=${encodeURIComponent(value)}`);
  if (mineCursor !== undefined) {
    for (const value of Array.isArray(mineCursor) ? mineCursor : [mineCursor])
      parts.push(`mineCursor=${encodeURIComponent(value)}`);
  }
  return `/communities${parts.length ? '?' + parts.join('&') : ''}`;
}
async function loadMine(position: MinePosition): Promise<MineResult> {
  if (position !== undefined && !opaqueMineCursor(position)) return { kind: 'invalid' };
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (position !== undefined) query.set('cursor', position);
  try {
    const page = await api<Page<CommunityView>>(`/api/v1/communities/mine?${query}`, {
      expectedStatus: 200,
      cache: 'no-store',
      rejectRedirect: true,
    });
    if (
      !Array.isArray(page?.items) ||
      page.items.length > PAGE_SIZE ||
      page.totalCount !== null ||
      (page.nextCursor !== null &&
        (!opaqueMineCursor(page.nextCursor) || page.nextCursor === position))
    )
      return { kind: 'unavailable' };
    const seen = new Set<string>();
    for (const row of page.items) {
      if (
        !row ||
        typeof row.id !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id) ||
        seen.has(row.id) ||
        typeof row.name !== 'string' ||
        !row.name.trim() ||
        typeof row.slug !== 'string' ||
        !row.slug.trim() ||
        !['MEMBER', 'MODERATOR', 'OWNER'].includes(row.viewerRole ?? '')
      )
        return { kind: 'unavailable' };
      seen.add(row.id);
    }
    return { kind: 'ok', page };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 400 && error.code === 'INVALID_CURSOR') return { kind: 'invalid' };
      if ([401, 403, 404].includes(error.status)) return { kind: 'denied' };
    }
    return { kind: 'unavailable' };
  }
}

export default async function CommunitiesPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    cursor?: string;
    category?: string | string[];
    mineCursor?: string | string[];
  }>;
}) {
  const { q, cursor, category: requestedCategory, mineCursor } = await searchParams;
  const category =
    typeof requestedCategory === 'string' && requestedCategory.trim()
      ? requestedCategory
      : undefined;
  const invalidCategory = requestedCategory !== undefined && category === undefined;
  const query = (q ?? '').trim();
  const t = await getT();

  // Search replaces discovery rather than sitting beside it: two lists of communities on one screen, one ranked
  // by size and one by relevance, is a screen nobody can read.
  if (query !== '') {
    const [results, pending] = await Promise.all([
      api<CommunityView[]>(
        `/api/v1/communities/search?q=${encodeURIComponent(query)}&limit=25`,
      ).catch(() => null),
      readCommunityInviteCount(),
    ]);

    return (
      <section aria-labelledby="communities-heading" className="space-y-16">
        <Header />
        <SearchForm initialQuery={query} />
        <CommunityInvitationLink pending={pending} t={t} />

        {results === null ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-sm text-text">{t('communities.searchError')}</p>
          </div>
        ) : results.length === 0 ? (
          <div className="nx-card p-24 text-center">
            <p className="text-sm font-medium text-text">{t('communities.noResults', { query })}</p>
            <p className="mt-4 text-xs text-text-muted">
              {/*
                Both reasons are worth naming. The two-character rule is a real server behaviour — a shorter
                query returns an empty list with a 200 rather than an error — and somebody typing "go" deserves
                to know that rather than concluding no communities exist.
              */}
              {query.length < 2 ? t('communities.tooShort') : t('communities.privateNotSearchable')}
            </p>
          </div>
        ) : (
          <ul className="nx-card divide-y divide-border">
            {results.map((community) => (
              <li key={community.id}>
                <CommunityCard community={community} />
              </li>
            ))}
          </ul>
        )}

        {/*
          No "more results" control, and that is deliberate: this endpoint takes no cursor. A button that
          silently re-ran the same query would be worse than saying the list is bounded.
        */}
        {results && results.length >= 25 ? (
          <p className="text-center text-xs text-text-subtle">{t('communities.first25')}</p>
        ) : null}
      </section>
    );
  }

  const discoverQuery = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor) {
    discoverQuery.set('cursor', cursor);
  }
  if (category) {
    discoverQuery.set('category', category);
  }

  const [discover, mine, invites] = await Promise.all([
    invalidCategory
      ? Promise.resolve({ ok: false as const, error: null })
      : api<Page<CommunityView>>(`/api/v1/communities?${discoverQuery}`).then(
          (page) => ({ ok: true as const, page }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
    // "Mine" and the invitation count are both allowed to fail alone: neither is the page, and a broken badge
    // must not take down discovery.
    loadMine(mineCursor),
    readCommunityInviteCount(),
  ]);

  const invalidDiscoveryCursor =
    !discover.ok &&
    discover.error instanceof ApiError &&
    discover.error.status === 400 &&
    discover.error.code === 'INVALID_CURSOR';
  return (
    <section aria-labelledby="communities-heading" className="space-y-24">
      <Header />
      <SearchForm initialQuery="" />

      <CommunityInvitationLink pending={invites} t={t} />

      {/* ------------------------------------------------------------- mine */}

      <section aria-labelledby="mine-heading" className="space-y-8">
        <h2 id="mine-heading" className="text-base font-semibold text-text">
          {t('communities.yours')}
        </h2>
        {mine.kind !== 'ok' ? (
          <div role="alert" className="nx-card p-16">
            <p>
              {t(
                mine.kind === 'invalid'
                  ? 'communities.mineCursorInvalid'
                  : mine.kind === 'denied'
                    ? 'communities.mineDenied'
                    : 'communities.mineUnavailable',
              )}
            </p>
            {mine.kind !== 'denied' ? (
              <a
                href={directoryHref(
                  cursor,
                  requestedCategory,
                  mine.kind === 'invalid' ? undefined : mineCursor,
                )}
                className="nx-btn-secondary mt-8"
              >
                {t(mine.kind === 'invalid' ? 'communities.mineLatest' : 'common.retry')}
              </a>
            ) : null}
          </div>
        ) : (
          <>
            {mine.page.items.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">
                {t(
                  mine.page.nextCursor || mineCursor !== undefined
                    ? 'communities.minePageEmpty'
                    : 'communities.mineEmpty',
                )}
              </p>
            ) : (
              <ul className="nx-card divide-y divide-border">
                {mine.page.items.map((community) => (
                  <li key={community.id}>
                    <CommunityCard community={community} />
                  </li>
                ))}
              </ul>
            )}
            {mineCursor !== undefined || mine.page.nextCursor ? (
              <nav
                aria-label={t('communities.yours')}
                className="flex flex-wrap justify-center gap-8"
              >
                {mineCursor !== undefined ? (
                  <a href={directoryHref(cursor, requestedCategory)} className="nx-btn-secondary">
                    {t('communities.mineLatest')}
                  </a>
                ) : null}
                {mine.page.nextCursor ? (
                  <a
                    href={directoryHref(cursor, requestedCategory, mine.page.nextCursor)}
                    className="nx-btn-secondary"
                  >
                    {t('communities.mineMore')}
                  </a>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </section>

      {/* ------------------------------------------------------------- discover */}

      <section aria-labelledby="discover-heading" className="space-y-8">
        <h2 id="discover-heading" className="text-base font-semibold text-text">
          {category ? t('communities.inCategory', { category }) : t('communities.discover')}
        </h2>

        {category || invalidCategory ? (
          <a href={directoryHref(undefined, undefined, mineCursor)} className="nx-btn-secondary">
            {t('communities.clearCategory')}
          </a>
        ) : null}
        {invalidCategory ? (
          <p role="alert" className="nx-card p-16 text-sm text-text">
            {t('communities.invalidCategory')}
          </p>
        ) : !discover.ok ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-sm text-text">
              {t(
                category && invalidDiscoveryCursor
                  ? 'communities.categoryCursorInvalid'
                  : 'communities.loadError',
              )}
            </p>
            <Link
              href={directoryHref(
                category && !invalidDiscoveryCursor ? cursor : undefined,
                category,
                mineCursor,
              )}
              prefetch={false}
              className="nx-btn-secondary mt-16"
            >
              {t(category && invalidDiscoveryCursor ? 'communities.backToTop' : 'common.retry')}
            </Link>
          </div>
        ) : discover.page.items.length === 0 && !discover.page.nextCursor ? (
          <div className="nx-card p-24 text-center">
            <p className="text-sm font-medium text-text">
              {category
                ? t('communities.categoryPageEmpty')
                : cursor
                  ? t('communities.noMore')
                  : t('communities.none')}
            </p>
            {!category ? (
              <p className="mt-4 text-xs text-text-muted">
                {cursor ? t('communities.endReached') : t('communities.beFirst')}
              </p>
            ) : null}
            {cursor ? (
              <Link
                href={directoryHref(undefined, category, mineCursor)}
                prefetch={false}
                className="nx-btn-secondary mt-16"
              >
                {t('communities.backToTop')}
              </Link>
            ) : !category ? (
              <Link href="/communities/new" className="nx-btn-primary mt-16">
                {t('communities.createCommunity')}
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            {discover.page.items.length > 0 ? (
              <ul className="nx-card divide-y divide-border">
                {discover.page.items.map((community) => (
                  <li key={community.id}>
                    <CommunityCard
                      community={community}
                      categoryHref={
                        !category &&
                        typeof community.category === 'string' &&
                        community.category.trim() &&
                        (community.visibility === 'PUBLIC' || community.visibility === 'RESTRICTED')
                          ? directoryHref(undefined, community.category, mineCursor)
                          : undefined
                      }
                    />
                  </li>
                ))}
              </ul>
            ) : category ? (
              <p className="nx-card p-16 text-sm text-text-muted">
                {t('communities.categoryPageEmpty')}
              </p>
            ) : null}

            {/*
              End of list is `nextCursor == null`, never a short page. Also note the cursor is bound to the
              category filter server-side, so it is carried together with it — changing the category invalidates
              the cursor rather than silently paging through the wrong set.
            */}
            {discover.page.nextCursor ? (
              <nav aria-label={t('communities.pagination')} className="flex justify-center">
                <Link
                  href={directoryHref(discover.page.nextCursor, category, mineCursor)}
                  prefetch={false}
                  className="nx-btn-secondary"
                >
                  {t('communities.more')}
                </Link>
              </nav>
            ) : null}
          </>
        )}
      </section>
    </section>
  );
}

async function Header() {
  const t = await getT();
  return (
    <div className="flex flex-wrap items-center gap-12">
      <h1 id="communities-heading" className="text-xl font-bold text-text">
        {t('nav.communities')}
      </h1>
      <div className="ms-auto flex flex-wrap items-center gap-8">
        <Link href="/communities/pending" prefetch={false} className="nx-btn-secondary">
          {t('communities.pendingPosts.title')}
        </Link>
        <Link href="/communities/new" className="nx-btn-primary">
          {t('communities.createButton')}
        </Link>
      </div>
    </div>
  );
}

/**
 * A plain GET form, so search works before any JavaScript loads and the query stays shareable.
 *
 * Note it posts to `/communities`, not to a separate route: an empty `q` falls back to discovery, which makes
 * clearing the box the same action as going back to browsing.
 */
async function SearchForm({ initialQuery }: { initialQuery: string }) {
  const t = await getT();
  return (
    <form action="/communities" method="get" role="search" className="flex gap-8">
      <label htmlFor="community-query" className="sr-only">
        {t('communities.searchLabel')}
      </label>
      <input
        id="community-query"
        name="q"
        type="search"
        defaultValue={initialQuery}
        placeholder={t('communities.searchLabel')}
        autoComplete="off"
        className="nx-input"
      />
      <button type="submit" className="nx-btn-secondary shrink-0">
        {t('common.search')}
      </button>
    </form>
  );
}
