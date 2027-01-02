import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden, ApiError, redirectUnauthenticated } from '@/lib/api';
import { compactCount, exactCount, shortDate } from '@/lib/format';
import {
  checkedRecentEngagement,
  checkedManagedPages,
  alignedPageGains,
  pageEngagementRate,
} from './overview-receipt';
import { checkedPageInsights } from './pages/[pageId]/insights/insights-receipt';
import { MANAGED_PAGE_LIMIT } from '@/lib/audience-summary';
import { AccessNotice, ErrorNote, PageHeader, StatTile, VerifiedBadge } from '@/components/ui';
import { DailyBars } from '@/components/DailyBars';
import { EngagementPanel } from '@/components/EngagementPanel';
import {
  readEngagementSeries,
  selectedEngagementWindow,
  ENGAGEMENT_WINDOW,
  ENGAGEMENT_WINDOWS,
} from '@/lib/engagement-receipt';
import type { CreatorDashboard, ProfileView } from '@/lib/types';

/** The windows the page-engagement comparison reads. Each is a real total from the server. */
const WINDOWS = [7, 30, 90] as const;

/**
 * How many pages' insights are summed into the daily chart.
 *
 * One request per page, so bounded. A creator with more pages than this sees the chart labelled with how
 * many it covers rather than a silently partial total.
 */
const INSIGHT_PAGES_MAX = 10;

export const metadata: Metadata = { title: 'Overview' };

/**
 * The studio landing page.
 *
 * Three reads, each degrading independently: the profile (which the shell already proved is
 * reachable), the creator's own recent posts, and the pages they administer. A recent-engagement
 * summary is computed from the posts the API already returns rather than a separate analytics call —
 * `GET /posts/mine` carries `reactionCount`, `commentCount` and `shareCount` on every row, so the
 * numbers here are the same ones a viewer would count, not an estimate.
 *
 * <h2>Engagement over time, from what the server actually measures</h2>
 * What exists:
 *
 *   - `GET /creators/me/engagement/series?days=N` — reactions, comments, shares and impressions per UTC
 *     day on the account's own posts, each counted on the day it happened. Drawn as four small charts;
 *   - `GET /creators/me/dashboard?days=N` — page engagement *totals* over a trailing window. Read at 7,
 *     30 and 90 days, those are three real measurements a creator can compare ("is the last week better
 *     than the monthly rate?") without the studio inventing a daily breakdown between them;
 *   - `GET /pages/{id}/insights` — the only genuinely daily series: gross new followers per page. Summed
 *     across the creator's pages by date.
 *
 * The "recent engagement" tiles stay lifetime totals of the last posts, and are labelled so: `/posts/mine`
 * counts are totals per post, and spreading them across the dates the posts were written would draw
 * engagement on days it did not happen. The per-day chart is the series above, never those totals.
 */
export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  const days = selectedEngagementWindow((await searchParams).days);
  const me = await api<ProfileView>('/api/v1/users/me');

  // A denied or malformed recent post list is not an authoritative count of zero posts.
  const read = { expectedStatus: 200, cache: 'no-store' as const };
  let recent: ReturnType<typeof checkedRecentEngagement> = null,
    recentDenied = false;
  try {
    recent = checkedRecentEngagement(
      await api<unknown>('/api/v1/posts/mine?limit=20', read),
      me.userId,
    );
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthenticated) await redirectUnauthenticated();
    if (error instanceof ApiError && error.isForbidden) recentDenied = true;
  }

  // Pages the creator holds a role on. No query is sent for a malformed or duplicated page id.
  let pageList: ReturnType<typeof checkedManagedPages> = null,
    pagesDenied = false;
  try {
    pageList = checkedManagedPages(
      await api<unknown>(`/api/v1/pages/mine?limit=${MANAGED_PAGE_LIMIT}`, read),
    );
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthenticated) await redirectUnauthenticated();
    if (error instanceof ApiError && error.isForbidden) pagesDenied = true;
  }
  const pageIds = pageList?.ids;
  const pageAudience = pageList ?? { pageCount: null, followers: null };

  // Daily engagement on the account's own posts. `null` for an account without the creator permission, which
  // then simply has no chart rather than a refusal in the middle of its overview.
  const engagement = days === null ? null : await readEngagementSeries(days);
  const engagementSeries = engagement?.status === 'ready' ? engagement.series : null;

  // Page engagement at three windows. `null` when the account holds no creator permission, which is
  // the same answer for every window, so the section is omitted rather than shown three times refused.
  const windows = await Promise.all(
    WINDOWS.map(async (days) => ({
      days,
      dashboard: await apiOrForbidden<CreatorDashboard>(
        `/api/v1/creators/me/dashboard?days=${days}`,
      ),
    })),
  );
  const hasDashboard = windows.some((entry) => entry.dashboard !== null);

  // Daily follower gains, summed only across exact native scoped identities in one UTC window.
  const insightPages = (pageIds ?? []).slice(0, INSIGHT_PAGES_MAX);
  const insights = await Promise.all(
    insightPages.map(async (pageId) => {
      try {
        return checkedPageInsights(
          await api<unknown>(`/api/v1/pages/${encodeURIComponent(pageId)}/insights?days=30`, read),
          pageId,
        );
      } catch {
        return null;
      }
    }),
  );
  const followerGains = alignedPageGains(insights);
  return (
    <>
      <PageHeader
        title={me.displayName ? `Hello, ${me.displayName}` : 'Overview'}
        description="A snapshot of your presence, recent content and pages."
      />

      {/* Identity summary */}
      <section className="nx-card mb-24 flex flex-wrap items-center gap-16 p-16">
        <div className="min-w-0">
          <div className="flex items-center gap-8">
            <span className="truncate text-lg font-semibold text-text">
              {me.displayName ?? me.handle ?? 'Your account'}
            </span>
            {me.verified ? <VerifiedBadge /> : null}
          </div>
          {me.handle ? <div className="text-sm text-text-muted">@{me.handle}</div> : null}
          {me.joinedAt ? (
            <div className="mt-4 text-xs text-text-subtle">Joined {shortDate(me.joinedAt)}</div>
          ) : null}
        </div>
        <dl className="ml-auto flex gap-24 text-sm">
          <div>
            <dt className="text-text-subtle">Followers</dt>
            <dd className="nx-num text-lg font-semibold text-text">
              {me.followerCount != null ? compactCount(Number(me.followerCount)) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-text-subtle">Following</dt>
            <dd className="nx-num text-lg font-semibold text-text">
              {me.followingCount != null ? compactCount(Number(me.followingCount)) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-text-subtle">Friends</dt>
            <dd className="nx-num text-lg font-semibold text-text">
              {me.friendCount != null ? compactCount(Number(me.friendCount)) : '—'}
            </dd>
          </div>
        </dl>
      </section>

      {/* Recent engagement, computed from the returned posts */}
      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Recent engagement
        {recent ? (
          <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
            across your last {recent.posts} {recent.posts === 1 ? 'post' : 'posts'}
          </span>
        ) : null}
      </h2>
      {recent ? (
        <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
          <StatTile value={recent.posts} label="Posts counted" />
          <StatTile value={recent.reactions} label="Reactions" />
          <StatTile value={recent.comments} label="Comments" />
          <StatTile value={recent.shares} label="Shares" />
        </div>
      ) : (
        <div className="mb-24">
          {recentDenied ? (
            <AccessNotice what="recent post engagement" />
          ) : (
            <ErrorNote message="Your recent post engagement could not be confirmed." />
          )}
        </div>
      )}

      <p className="-mt-12 mb-24 text-xs text-text-subtle">
        {recent ? 'Lifetime totals of those posts.' : 'Recent lifetime totals are unavailable.'}
        {engagementSeries ? ' The chart below counts activity on the day it happened.' : ''}{' '}
        Follower growth is on{' '}
        <Link href="/audience" className="nx-focusable rounded-sm underline">
          Audience
        </Link>
        .
      </p>

      {engagement?.status !== 'denied' ? (
        <form action="/" method="get" className="mb-12 flex flex-wrap items-end gap-8">
          <label className="flex flex-col gap-4 text-sm">
            Daily engagement period (UTC)
            <select
              name="days"
              defaultValue={String(days ?? ENGAGEMENT_WINDOW)}
              className="nx-input"
            >
              {ENGAGEMENT_WINDOWS.map((window) => (
                <option key={window} value={window}>
                  Last {window} days
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="nx-btn-secondary">
            Apply period
          </button>
        </form>
      ) : null}
      {days === null ? (
        <div className="mb-24">
          <ErrorNote message="Choose a supported daily engagement period." />
          <Link href="/" prefetch={false} className="nx-btn-secondary">
            Return to last 30 days
          </Link>
        </div>
      ) : engagementSeries ? (
        <EngagementPanel series={engagementSeries} />
      ) : engagement?.status === 'unavailable' ? (
        <ErrorNote message="Daily engagement could not be confirmed right now." />
      ) : (
        <p className="mb-24 text-sm text-text-muted">
          Daily engagement insights are not available to this account.
        </p>
      )}

      {hasDashboard ? (
        <>
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Page post engagement by publication window
          </h2>
          <div className="nx-card mb-24 overflow-x-auto">
            <table className="nx-table">
              <caption className="sr-only">
                Page engagement totals for posts published in each of the last 7, 30 and 90 UTC day
                windows
              </caption>
              <thead>
                <tr>
                  <th scope="col">Window</th>
                  <th scope="col">Pages covered</th>
                  <th scope="col">Posts</th>
                  <th scope="col">Reactions</th>
                  <th scope="col">Comments</th>
                  <th scope="col">Shares</th>
                  <th scope="col">Impressions</th>
                  <th scope="col">Interactions per 100 impressions</th>
                </tr>
              </thead>
              <tbody>
                {windows.map(({ days, dashboard }) => (
                  <tr key={days}>
                    <th scope="row" className="font-medium">
                      Last {days} days
                    </th>
                    {dashboard ? (
                      <>
                        <td className="nx-num">{exactCount(dashboard.pages.length)}</td>
                        <td className="nx-num">{exactCount(dashboard.totals.posts)}</td>
                        <td className="nx-num">{exactCount(dashboard.totals.reactions)}</td>
                        <td className="nx-num">{exactCount(dashboard.totals.comments)}</td>
                        <td className="nx-num">{exactCount(dashboard.totals.shares)}</td>
                        <td className="nx-num">{exactCount(dashboard.totals.impressions)}</td>
                        {/* Native no-impression denominator is distinct from a confirmed zero rate. */}
                        <td className="nx-num">{pageEngagementRate(dashboard.totals)}</td>
                      </>
                    ) : (
                      <td colSpan={7} className="text-text-muted">
                        Not available to this account.
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="-mt-12 mb-24 text-xs text-text-subtle">
            Each UTC window covers live posts published during that window on the pages returned (up
            to 25). These are their current totals, not interactions that happened only during the
            window. Impressions are reconciled rather than exact. The rate counts reactions,
            comments and shares together per 100 impressions; it can exceed 100% and is not the
            share of viewers who engaged. No impressions means no rate.
          </p>
        </>
      ) : null}

      {followerGains && followerGains.covered > 0 ? (
        <div className="mb-24">
          <DailyBars
            label={`New page followers per day, last 30 days${
              followerGains.covered > 1 ? ` (${followerGains.covered} pages combined)` : ''
            }`}
            points={followerGains.points}
          />
          <p className="mt-8 text-xs text-text-subtle">
            Gross additions — unfollows are not counted, because an unfollow leaves no row to count.
            Covers {followerGains.covered} of {pageIds?.length} listed pages in the same UTC window.
          </p>
        </div>
      ) : (pageIds?.length ?? 0) > 0 || (pageList === null && !pagesDenied) ? (
        <p className="mb-24 text-sm text-text-muted">
          Daily page follower gains are unavailable for the listed pages.
        </p>
      ) : null}

      {/* Pages summary */}
      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">Pages</h2>
      <div className="mb-12 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={pageAudience.pageCount} label="Pages listed" />
        <StatTile value={pageAudience.followers} label="Listed page followers" />
      </div>
      {pagesDenied ? (
        <div className="mb-12">
          <AccessNotice what="your pages and their followers" />
        </div>
      ) : pageList === null ? (
        <ErrorNote message="The listed pages could not be confirmed." />
      ) : (
        <p className="mb-12 text-xs text-text-subtle">
          Counts cover up to {MANAGED_PAGE_LIMIT} pages returned by the management API. Followers
          shared between pages are counted on each page.
        </p>
      )}
      <div className="flex gap-12">
        <Link href="/content" className="nx-btn-secondary">
          Manage content
        </Link>
        <Link href="/pages" className="nx-btn-secondary">
          Manage pages
        </Link>
      </div>
    </>
  );
}
