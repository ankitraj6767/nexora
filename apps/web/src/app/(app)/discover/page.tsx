import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { CommunityView, FeedResponse, RecommendationView, Trending } from '@/lib/types';
import { hydratePeople } from '@/lib/people';
import { hasConfirmedEmptyGraphSuggestions, worthShowing } from '@/lib/recommendations';
import { compactCount } from '@/lib/format';
import { getT } from '@/i18n/server';
import { ownListScope } from '../settings/own-list-scope';
import { PersonSuggestion } from './PersonSuggestion';
import { CommunitySuggestion } from './CommunitySuggestion';
import { RecommendedPost } from './RecommendedPost';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav.discover') };
}

/**
 * Discover: trending hashtags, people, creators, communities and recommended posts.
 *
 * Recommended posts are `GET /feed/discover` — the recommendations module's POSTS pipeline (friends-of-follows,
 * followed and engaged hashtags, the viewer's communities, and globally engaging posts as the fallback), hydrated
 * through the privacy gate. Ranked by a heuristic formula, not a model, and not chronological.
 *
 * <h2>Every panel is allowed to be empty, and an empty panel is not an error</h2>
 * This is the single most important thing about this screen. The recommenders generate candidates from the
 * viewer's own graph — mutual friends, reciprocal follows, shared communities — so a brand-new account with no
 * follows and no memberships has genuinely nothing to suggest, and the correct output is an empty list with a
 * `200`. Generation happens inline on a cache miss rather than in a worker, precisely so an empty result is never
 * a cold-cache artefact: if it is empty, it is empty.
 *
 * A confirmed empty graph gets its own explanation, even if the global trending or posts sections have content.
 *
 * <h2>Trending is usually empty too, for a completely different reason</h2>
 * A tag needs 25 distinct authors inside a six-hour window and a rising author count against the preceding
 * eighteen. `computedAt` is what distinguishes the three states, and they must not be collapsed:
 *
 *   - absent → the worker has never run. Say nothing; a "nothing is trending" claim would be false.
 *   - present, no terms → it ran and nothing qualified. That is a real, sayable answer.
 *   - present, with terms → show them.
 *
 * Nulls are omitted from every response in this API, so "absent" and "null" are the same thing on the wire.
 *
 * <h2>Hydration costs one call per community</h2>
 * People come back from `/users/summaries` in one batched call. Communities have no batch endpoint, so each
 * candidate is one `GET /communities/{id}` — bounded by the six suggestions requested, each allowed to fail alone.
 * Worth naming because it looks like an N+1 that somebody should fix: the fix is a server-side batch route, not a
 * loop removed from here.
 */

/** Six per section. Enough to be useful, short enough that nobody scrolls past the next section. */
const PER_SECTION = 6;

export default async function DiscoverPage() {
  const [t, owner] = await Promise.all([getT(), ownListScope()]);
  const [trending, people, creators, communityPicks, recommended] = await Promise.all([
    api<Trending>('/api/v1/search/trending?limit=10').catch(() => null),
    api<RecommendationView[]>(`/api/v1/recommendations/people?limit=${PER_SECTION}`).catch(
      () => null,
    ),
    api<RecommendationView[]>(`/api/v1/recommendations/creators?limit=${PER_SECTION}`).catch(
      () => null,
    ),
    api<RecommendationView[]>(`/api/v1/recommendations/communities?limit=${PER_SECTION}`).catch(
      () => null,
    ),
    // Recommended posts, already hydrated and privacy-gated. `'error'` rather than null, because unlike the
    // suggestion panels this section has an error state with a retry: it is the page's main content.
    api<FeedResponse>(`/api/v1/feed/discover?limit=${PER_SECTION}`).catch(() => 'error' as const),
  ]);

  /*
   * People and creators share a generator today, so the same account can appear in both. Deduplicated here rather
   * than server-side, because the two routes exist to diverge — a person is suggested because you probably know
   * them, a creator because you probably want to read them — and the server is right not to couple them. The
   * client is the only place that knows both lists are on one screen.
   */
  const seen = new Set<string>();
  const peoplePicks = (people ?? []).filter((pick) => {
    if (seen.has(pick.candidateId)) {
      return false;
    }
    seen.add(pick.candidateId);
    return true;
  });
  const creatorPicks = (creators ?? []).filter((pick) => {
    if (seen.has(pick.candidateId)) {
      return false;
    }
    seen.add(pick.candidateId);
    return true;
  });

  const [summaries, communities] = await Promise.all([
    hydratePeople([...peoplePicks, ...creatorPicks].map((pick) => pick.candidateId)),
    Promise.all(
      (communityPicks ?? []).map((pick) =>
        api<CommunityView>(`/api/v1/communities/${pick.candidateId}`)
          .then((community) => ({ pick, community }))
          .catch(() => null),
      ),
    ),
  ]);

  const resolvedCommunities = communities.filter(
    (entry): entry is { pick: RecommendationView; community: CommunityView } => entry !== null,
  );

  const trendingTerms = trending?.terms ?? [];
  const showPeople = worthShowing(peoplePicks) && summaries.size > 0;
  const showCreators = worthShowing(creatorPicks) && summaries.size > 0;
  const showCommunities =
    worthShowing(resolvedCommunities.map((entry) => entry.pick)) && resolvedCommunities.length > 0;
  const recommendedPosts = recommended === 'error' ? [] : recommended.items;
  const graphIsEmpty = hasConfirmedEmptyGraphSuggestions(people, creators, communityPicks);
  const hasContent =
    trendingTerms.length > 0 ||
    showPeople ||
    showCreators ||
    showCommunities ||
    recommendedPosts.length > 0;

  return (
    <section aria-labelledby="discover-heading" className="space-y-24">
      <h1 id="discover-heading" className="text-xl font-bold text-text">
        {t('nav.discover')}
      </h1>

      {/* ------------------------------------------------------------- trending */}

      <section aria-labelledby="trending-heading" className="space-y-8">
        <h2 id="trending-heading" className="text-base font-semibold text-text">
          {t('rail.trending')}
        </h2>

        {trendingTerms.length > 0 ? (
          <ul className="nx-card divide-y divide-border">
            {trendingTerms.map((term) => (
              <li key={term.term}>
                <Link
                  href={`/search?q=${encodeURIComponent(`#${term.term}`)}&tab=tags`}
                  className="nx-focusable flex items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text">
                    #{term.term}
                  </span>
                  {/*
                    The count is of distinct *accounts*, not posts — that is the anti-manipulation control, since
                    one account posting a tag two hundred times contributes one. Labelled "people" rather than
                    "posts" because calling it posts would misreport it by orders of magnitude.
                  */}
                  <span className="shrink-0 text-xs text-text-muted">
                    {t('discover.peopleCount', { count: compactCount(term.volume) })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : trending?.computedAt ? (
          <div className="nx-card p-24 text-center">
            <p className="text-sm text-text">{t('rail.nothingTrending')}</p>
            <p className="mt-4 text-xs text-text-muted">{t('discover.trendingRising')}</p>
          </div>
        ) : (
          /*
            No `computedAt`, so the worker has not produced a list yet. Saying "nothing is trending" here would be
            a false claim about the world rather than an honest statement about us, and the server distinguishes
            the two cases specifically so a client can tell them apart.
          */
          <div className="nx-card p-24 text-center">
            <p className="text-sm text-text">{t('discover.trendingNotReady')}</p>
            <p className="mt-4 text-xs text-text-muted">{t('discover.trendingSchedule')}</p>
          </div>
        )}
      </section>

      {/* ------------------------------------------------------------- people */}

      {showPeople ? (
        <section aria-labelledby="people-heading" className="space-y-8">
          <h2 id="people-heading" className="text-base font-semibold text-text">
            {t('rail.people')}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {peoplePicks.map((pick) => {
              const person = summaries.get(pick.candidateId);
              /*
                A suggestion whose account did not hydrate is dropped, not rendered as "Someone".
                `/users/summaries` omits ids the viewer may not see, so an absent summary means the account is
                blocked, private or gone — and a suggestion the viewer cannot even look at is not a suggestion.
                This is the opposite of the notification tray, where the *event* still happened and is worth
                showing anonymously.
              */
              if (!person) {
                return null;
              }
              return (
                <li key={pick.candidateId}>
                  <PersonSuggestion
                    key={
                      (owner ? owner.userId + ':' + owner.binding : 'unavailable') +
                      ':' +
                      person.userId
                    }
                    owner={owner}
                    recommendation={pick}
                    person={person}
                    domain="PEOPLE"
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {/* ------------------------------------------------------------- creators */}

      {showCreators ? (
        <section aria-labelledby="creators-heading" className="space-y-8">
          <h2 id="creators-heading" className="text-base font-semibold text-text">
            {t('discover.creatorsToFollow')}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {creatorPicks.map((pick) => {
              const person = summaries.get(pick.candidateId);
              if (!person) {
                return null;
              }
              return (
                <li key={pick.candidateId}>
                  <PersonSuggestion
                    key={
                      (owner ? owner.userId + ':' + owner.binding : 'unavailable') +
                      ':' +
                      person.userId
                    }
                    owner={owner}
                    recommendation={pick}
                    person={person}
                    domain="CREATORS"
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {/* ------------------------------------------------------------- communities */}

      {showCommunities ? (
        <section aria-labelledby="communities-heading" className="space-y-8">
          <h2 id="communities-heading" className="text-base font-semibold text-text">
            {t('discover.communitiesToJoin')}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {resolvedCommunities.map(({ pick, community }) => (
              <li key={pick.candidateId}>
                <CommunitySuggestion
                  key={
                    (owner ? owner.userId + ':' + owner.binding : 'unavailable') +
                    ':' +
                    community.id
                  }
                  owner={owner}
                  recommendation={pick}
                  community={community}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* ------------------------------------------------------------- recommended posts */}

      {/*
        `GET /feed/discover`: the recommended-posts pipeline, hydrated. The note under the heading says how it is
        chosen, in plain words and without claiming a model — it is a weighted formula over public posts, and the
        personal sources only run when personalised recommendations are on. Rendered whenever it has posts or
        failed; when it is merely empty it says so only if something else is on the page, because the page-level
        graph explanation below covers a new account without suggestions.
      */}
      {recommended === 'error' || recommendedPosts.length > 0 || hasContent ? (
        <section aria-labelledby="recommended-posts-heading" className="space-y-8">
          <h2 id="recommended-posts-heading" className="text-base font-semibold text-text">
            {t('discover.recommendedPosts')}
          </h2>
          <p className="text-xs text-text-muted">{t('discover.recommendedPostsNote')}</p>
          {recommended === 'error' ? (
            <div role="alert" className="nx-card p-24 text-center">
              <p className="text-sm text-text">{t('discover.recommendedPostsError')}</p>
              <Link href="/discover" className="nx-btn-secondary mt-16">
                {t('common.retry')}
              </Link>
            </div>
          ) : recommendedPosts.length === 0 ? (
            <div className="nx-card p-24 text-center">
              <p className="text-sm text-text">{t('discover.recommendedPostsEmpty')}</p>
            </div>
          ) : (
            <>
              <ul className="space-y-16">
                {recommendedPosts.map((post) => (
                  <li key={post.id}>
                    <RecommendedPost
                      key={
                        (owner ? owner.userId + ':' + owner.binding : 'unavailable') + ':' + post.id
                      }
                      owner={owner}
                      post={post}
                    />
                  </li>
                ))}
              </ul>
              <Link href="/feed?tab=discover" className="nx-btn-secondary">
                {t('discover.recommendedPostsMore')}
              </Link>
            </>
          )}
        </section>
      ) : null}

      {/* ------------------------------------------------------------- empty */}

      {graphIsEmpty ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg text-text">{t('discover.emptyTitle')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {/*
              The reason, not just the fact. Suggestions come from the viewer's own graph — mutual friends,
              reciprocal follows, shared communities — so an account with no connections has nothing to compute
              from. That is worth saying, because the alternative reading is that the product is broken.
            */}
            {t('discover.emptyBody')}
          </p>
          <div className="mt-16 flex flex-wrap justify-center gap-8">
            <Link href="/search" className="nx-btn-primary">
              {t('discover.findPeople')}
            </Link>
            <Link href="/communities" className="nx-btn-secondary">
              {t('discover.browseCommunities')}
            </Link>
          </div>
        </div>
      ) : null}
    </section>
  );
}
