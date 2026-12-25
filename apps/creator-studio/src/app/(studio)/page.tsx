import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden } from '@/lib/api';
import { compactCount, exactCount, percent, shortDate } from '@/lib/format';
import { sumByDate } from '@/lib/series';
import { MANAGED_PAGE_LIMIT, listedPageAudience } from '@/lib/audience-summary';
import { AccessNotice, PageHeader, StatTile, VerifiedBadge } from '@/components/ui';
import { DailyBars } from '@/components/DailyBars';
import { EngagementPanel } from '@/components/EngagementPanel';
import type {
  CreatorDashboard,
  CreatorEngagementSeries,
  Page,
  PageInsights,
  PageView,
  PostView,
  ProfileView,
} from '@/lib/types';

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
 *   - `GET /creators/me/engagement/series?days=30` — reactions, comments, shares and impressions per UTC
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
export default async function OverviewPage() {
  const me = await api<ProfileView>('/api/v1/users/me');

  // Recent posts. `/posts/mine` returns a bare array (newest first), not a Page envelope.
  const recent = (await apiOrForbidden<PostView[]>('/api/v1/posts/mine?limit=20')) ?? [];

  // Pages the creator holds a role on. This is a Page<PageView> envelope.
  const pageList = await apiOrForbidden<Page<PageView>>(
    `/api/v1/pages/mine?limit=${MANAGED_PAGE_LIMIT}`,
  );
  const pages = pageList?.items ?? [];

  const engagement = recent.reduce(
    (acc, post) => {
      acc.reactions += post.reactionCount;
      acc.comments += post.commentCount;
      acc.shares += post.shareCount;
      return acc;
    },
    { reactions: 0, comments: 0, shares: 0 },
  );

  const pageAudience = listedPageAudience(pageList);

  // Daily engagement on the account's own posts. `null` for an account without the creator permission, which
  // then simply has no chart rather than a refusal in the middle of its overview.
  const engagementSeries = await apiOrForbidden<CreatorEngagementSeries>(
    '/api/v1/creators/me/engagement/series?days=30',
  );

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

  // Daily follower gains, summed by date across the pages whose insights this account may read.
  const insightPages = pages.slice(0, INSIGHT_PAGES_MAX);
  const insights = await Promise.all(
    insightPages.map(async (page) => {
      try {
        return await apiOrForbidden<PageInsights>(
          `/api/v1/pages/${encodeURIComponent(page.id)}/insights?days=30`,
        );
      } catch {
        // A page deleted or unpublished between the two reads. One page must not take down the overview.
        return null;
      }
    }),
  );
  const readable = insights.filter((entry): entry is PageInsights => entry !== null);
  const followerGains = sumByDate(
    readable.map((entry) =>
      entry.series.map((point) => ({ date: point.date, value: point.gained })),
    ),
  );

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
        <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
          across your last {recent.length} {recent.length === 1 ? 'post' : 'posts'}
        </span>
      </h2>
      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={recent.length} label="Posts counted" />
        <StatTile value={engagement.reactions} label="Reactions" />
        <StatTile value={engagement.comments} label="Comments" />
        <StatTile value={engagement.shares} label="Shares" />
      </div>

      <p className="-mt-12 mb-24 text-xs text-text-subtle">
        Lifetime totals of those posts.
        {engagementSeries ? ' The chart below counts activity on the day it happened.' : ''}{' '}
        Follower growth is on{' '}
        <Link href="/audience" className="nx-focusable rounded-sm underline">
          Audience
        </Link>
        .
      </p>

      {engagementSeries ? <EngagementPanel series={engagementSeries} /> : null}

      {hasDashboard ? (
        <>
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Page engagement over time
          </h2>
          <div className="nx-card mb-24 overflow-x-auto">
            <table className="nx-table">
              <caption className="sr-only">
                Page engagement across the pages returned for each of the last 7, 30 and 90 day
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
                  <th scope="col">Engagement rate</th>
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
                        {/* Absent means nothing was seen — not that nobody engaged. "—", never 0%. */}
                        <td className="nx-num">{percent(dashboard.totals.engagementRate)}</td>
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
            Each window covers the pages returned by its dashboard response (up to 25). Impressions
            are reconciled rather than counted exactly; the engagement rate is blank when nothing
            was seen.
          </p>
        </>
      ) : null}

      {readable.length > 0 ? (
        <div className="mb-24">
          <DailyBars
            label={`New page followers per day, last 30 days${
              readable.length > 1 ? ` (${readable.length} pages combined)` : ''
            }`}
            points={followerGains}
          />
          <p className="mt-8 text-xs text-text-subtle">
            Gross additions — unfollows are not counted, because an unfollow leaves no row to count.
            Covers {readable.length} of {pages.length} listed pages.
          </p>
        </div>
      ) : pages.length > 0 ? (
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
      {pageList === null ? (
        <div className="mb-12">
          <AccessNotice what="your pages and their followers" />
        </div>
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
