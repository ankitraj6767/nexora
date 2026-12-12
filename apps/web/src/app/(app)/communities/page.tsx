import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { CommunityView, InviteCount, Page } from '@/lib/types';
import { getT } from '@/i18n/server';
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
 * <h2>`/communities/mine` is a single page, permanently</h2>
 * It returns a `Page` but its `nextCursor` is always null — the service decodes the cursor only to validate it.
 * So this must not become an infinite scroller; it is at most `limit` memberships. Stated here because the type
 * says otherwise and a future reader would reasonably assume paging works.
 *
 * <h2>Discovery excludes private communities in SQL</h2>
 * Not filtered afterwards, so a page cannot come back silently short for that reason. It *can* still be short
 * for a different one — the projector skips a community the viewer may not know exists — which is why end-of-list
 * is decided by `nextCursor` and never by comparing length to the requested limit.
 */

const PAGE_SIZE = 20;

export default async function CommunitiesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; cursor?: string; category?: string }>;
}) {
  const { q, cursor, category } = await searchParams;
  const query = (q ?? '').trim();
  const t = await getT();

  // Search replaces discovery rather than sitting beside it: two lists of communities on one screen, one ranked
  // by size and one by relevance, is a screen nobody can read.
  if (query !== '') {
    const results = await api<CommunityView[]>(
      `/api/v1/communities/search?q=${encodeURIComponent(query)}&limit=25`,
    ).catch(() => null);

    return (
      <section aria-labelledby="communities-heading" className="space-y-16">
        <Header />
        <SearchForm initialQuery={query} />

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
    api<Page<CommunityView>>(`/api/v1/communities?${discoverQuery}`).then(
      (page) => ({ ok: true as const, page }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    // "Mine" and the invitation count are both allowed to fail alone: neither is the page, and a broken badge
    // must not take down discovery.
    api<Page<CommunityView>>(`/api/v1/communities/mine?limit=${PAGE_SIZE}`).catch(() => null),
    api<InviteCount>('/api/v1/communities/invites/count').catch(() => ({ pending: 0 })),
  ]);

  return (
    <section aria-labelledby="communities-heading" className="space-y-24">
      <Header />
      <SearchForm initialQuery="" />

      {invites.pending > 0 ? (
        <Link
          href="/communities/invites"
          className="nx-focusable nx-card flex items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover"
        >
          <span className="flex size-40 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-sm font-semibold text-accent-text">
            {invites.pending > 99 ? '99+' : invites.pending}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-text">
              {t('communities.invitations', { count: invites.pending })}
            </span>
            <span className="block text-xs text-text-muted">
              {t('communities.invitationsHint')}
            </span>
          </span>
          <span aria-hidden="true" className="shrink-0 text-text-subtle">
            →
          </span>
        </Link>
      ) : null}

      {/* ------------------------------------------------------------- mine */}

      {mine && mine.items.length > 0 ? (
        <section aria-labelledby="mine-heading" className="space-y-8">
          <h2 id="mine-heading" className="text-base font-semibold text-text">
            {t('communities.yours')}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {mine.items.map((community) => (
              <li key={community.id}>
                <CommunityCard community={community} />
              </li>
            ))}
          </ul>
          {/*
            No pagination control. `mine.nextCursor` is always null server-side, so a "more" link would render
            once and never work. If somebody is in more than 20 communities this list is genuinely incomplete,
            and saying so is better than a dead button.
          */}
          {mine.items.length >= PAGE_SIZE ? (
            <p className="text-xs text-text-subtle">
              {t('communities.mineCapped', { count: PAGE_SIZE })}
            </p>
          ) : null}
        </section>
      ) : null}

      {/* ------------------------------------------------------------- discover */}

      <section aria-labelledby="discover-heading" className="space-y-8">
        <h2 id="discover-heading" className="text-base font-semibold text-text">
          {category ? t('communities.inCategory', { category }) : t('communities.discover')}
        </h2>

        {!discover.ok ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-sm text-text">{t('communities.loadError')}</p>
            <Link href="/communities" className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </Link>
          </div>
        ) : discover.page.items.length === 0 ? (
          <div className="nx-card p-24 text-center">
            <p className="text-sm font-medium text-text">
              {cursor ? t('communities.noMore') : t('communities.none')}
            </p>
            <p className="mt-4 text-xs text-text-muted">
              {cursor ? t('communities.endReached') : t('communities.beFirst')}
            </p>
            {cursor ? (
              <Link href="/communities" className="nx-btn-secondary mt-16">
                {t('communities.backToTop')}
              </Link>
            ) : (
              <Link href="/communities/new" className="nx-btn-primary mt-16">
                {t('communities.createCommunity')}
              </Link>
            )}
          </div>
        ) : (
          <>
            <ul className="nx-card divide-y divide-border">
              {discover.page.items.map((community) => (
                <li key={community.id}>
                  <CommunityCard community={community} />
                </li>
              ))}
            </ul>

            {/*
              End of list is `nextCursor == null`, never a short page. Also note the cursor is bound to the
              category filter server-side, so it is carried together with it — changing the category invalidates
              the cursor rather than silently paging through the wrong set.
            */}
            {discover.page.nextCursor ? (
              <nav aria-label={t('communities.pagination')} className="flex justify-center">
                <Link
                  href={`/communities?cursor=${encodeURIComponent(discover.page.nextCursor)}${
                    category ? `&category=${encodeURIComponent(category)}` : ''
                  }`}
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
