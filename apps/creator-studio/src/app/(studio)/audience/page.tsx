import type { Metadata } from 'next';
import Link from 'next/link';
import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import {
  checkedFollowerSeries,
  FOLLOWER_WINDOW,
  FOLLOWER_WINDOWS,
  selectedFollowerWindow,
} from './follower-receipt';
import { compactCount, exactCount, shortUtcDate } from '@/lib/format';
import {
  AccessNotice,
  ErrorNote,
  PageHeader,
  StatTile,
  EmptyState,
  PageStatePill,
} from '@/components/ui';
import { DailyBars } from '@/components/DailyBars';
import { MANAGED_PAGE_LIMIT, followerRelationships } from '@/lib/audience-summary';
import type { CreatorFollowerSeries } from '@/lib/types';
import { readOwnScope, readManagedPages } from '../pages/managed-pages-read';

export const metadata: Metadata = { title: 'Audience' };

/** A signed count, "+12" / "−3" / "0". `compactCount` clamps negatives, which would hide a net loss. */
function signedCount(value: number): string {
  if (value > 0) {
    return `+${exactCount(value)}`;
  }
  if (value < 0) {
    return `\u2212${exactCount(-value)}`;
  }
  return exactCount(0);
}

/**
 * The audience overview: personal followers plus listed pages' followers in one place.
 *
 * Counts are aggregated from the profile and bounded `GET /pages/mine`. Profile follower growth comes from
 * `GET /creators/me/followers/series`, which needs the creator insights permission, so a `403` degrades that
 * section alone to an access notice. Per-page growth lives on each page's own insights screen, which this
 * links to; a cross-page time series would need a demographics join the platform deliberately does not offer.
 */

export default async function AudiencePage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  const days = selectedFollowerWindow((await searchParams).days);
  const own = await readOwnScope();
  const pageList =
    own.status === 'ready' ? await readManagedPages(own.value.actor) : { status: own.status };
  const pages = pageList.status === 'ready' ? pageList.value : [];
  const pageAudience =
    pageList.status === 'ready'
      ? {
          pageCount: pages.length,
          followers: followerRelationships(pages.map((page) => page.followerCount)),
        }
      : { pageCount: null, followers: null };
  const personalFollowers = own.status === 'ready' ? own.value.followers : null;
  let series: CreatorFollowerSeries | null = null,
    seriesDenied = own.status === 'denied';
  if (own.status === 'ready' && days !== null) {
    try {
      series = checkedFollowerSeries(
        await api<unknown>(`/api/v1/creators/me/followers/series?days=${days}`, {
          expectedStatus: 200,
          cache: 'no-store',
        }),
        days,
      );
    } catch (error) {
      if (error instanceof ApiError && error.isUnauthenticated) await redirectUnauthenticated();
      if (error instanceof ApiError && error.isForbidden) seriesDenied = true;
    }
  }

  return (
    <>
      <PageHeader
        title="Audience"
        description="Follower counts across your profile and listed pages."
      />

      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={personalFollowers} label="Profile followers" />
        <StatTile value={pageAudience.followers} label="Listed page followers" />
        <StatTile
          value={followerRelationships([personalFollowers, pageAudience.followers])}
          label="Follower relationships"
          hint="Not unique people"
        />
        <StatTile value={pageAudience.pageCount} label="Pages listed" />
      </div>

      <p className="-mt-12 mb-24 text-xs text-text-subtle">
        Page figures cover up to {MANAGED_PAGE_LIMIT} pages returned by the management API. The same
        person can follow your profile and more than one page, so the combined figure counts
        follower relationships, not unique people.
      </p>

      {own.status === 'ready' ? (
        <form action="/audience" method="get" className="mb-12 flex flex-wrap items-end gap-8">
          <label className="flex flex-col gap-4 text-sm">
            Profile follower growth period (UTC)
            <select name="days" defaultValue={String(days ?? FOLLOWER_WINDOW)} className="nx-input">
              {FOLLOWER_WINDOWS.map((window) => (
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
      {own.status === 'ready' && days === null ? (
        <div className="mb-24">
          <ErrorNote message="Choose a supported follower growth period." />
          <Link href="/audience" className="nx-btn-secondary">
            Return to last 30 days
          </Link>
        </div>
      ) : series ? (
        <FollowerGrowth series={series} />
      ) : (
        <div className="mb-24">
          {seriesDenied ? (
            <AccessNotice what="profile follower growth" />
          ) : (
            <ErrorNote message="Profile follower growth could not be confirmed right now." />
          )}
        </div>
      )}
      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        By page
      </h2>

      {pageList.status === 'unavailable' ? (
        <ErrorNote message="Your managed pages and their followers could not be confirmed." />
      ) : pageList.status === 'denied' ? (
        <AccessNotice what="your pages and their followers" />
      ) : pages.length === 0 ? (
        <EmptyState
          title="No pages yet"
          body="Create a page to build an audience separate from your personal profile."
          action={
            <Link href="/pages/new" className="nx-btn-primary">
              Create a page
            </Link>
          }
        />
      ) : (
        <div className="nx-card overflow-hidden">
          <table className="nx-table">
            <thead>
              <tr>
                <th>Page</th>
                <th>State</th>
                <th className="text-right">Followers</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {pages
                .slice()
                .sort((a, b) => b.followerCount - a.followerCount)
                .map((page) => (
                  <tr key={page.id}>
                    <td>
                      <Link href={`/pages/${page.id}`} className="nx-focusable font-medium">
                        {page.name}
                      </Link>
                      <span className="ml-4 text-text-subtle">/{page.slug}</span>
                    </td>
                    <td>
                      <PageStatePill state={page.state} />
                    </td>
                    <td className="nx-num text-right">{compactCount(page.followerCount)}</td>
                    <td className="text-right">
                      <Link
                        href={`/pages/${page.id}/insights`}
                        className="nx-btn-ghost px-8 text-xs"
                      >
                        Insights
                      </Link>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/**
 * Profile follower movement per UTC day: gains and losses as two bar charts (both non-negative, which is
 * what `DailyBars` draws), window totals as tiles, and the day-by-day table including the running total.
 *
 * The running total is rebuilt on the server backwards from today's live count. It is absent for the days
 * where that rebuild would go below zero — history the server never recorded — and always for a contiguous
 * run at the start of the window, so the earliest day that has one is all the copy needs to name.
 */
function FollowerGrowth({ series }: { series: CreatorFollowerSeries }) {
  const { days } = series;
  const gained = days.reduce((sum, day) => sum + day.gained, 0);
  const lost = days.reduce((sum, day) => sum + day.lost, 0);
  const firstWithTotal = days.find((day) => day.total != null);
  const missingTotals = days.some((day) => day.total == null);
  return (
    <section aria-labelledby="follower-growth" className="mb-24">
      <h2
        id="follower-growth"
        className="mb-4 text-sm font-semibold uppercase tracking-wide text-text-muted"
      >
        Profile follower growth
      </h2>
      <p className="mb-12 text-xs text-text-subtle">
        {shortUtcDate(series.from)} to {shortUtcDate(series.to)}, by UTC day
      </p>
      <div className="mb-12 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={series.followers} label="Followers now" />
        <StatTile value={gained} label="Gained" />
        <StatTile value={lost} label="Lost" />
        <StatTile value={signedCount(gained - lost)} label="Net" />
      </div>
      <div className="grid gap-12 lg:grid-cols-2">
        <DailyBars
          label="Followers gained per day"
          points={days.map((day) => ({ date: day.date, value: day.gained }))}
        />
        <DailyBars
          label="Followers lost per day"
          points={days.map((day) => ({ date: day.date, value: day.lost }))}
        />
      </div>
      <p className="mt-8 text-xs text-text-subtle">
        Gained counts every follow that began that day, including ones since removed. Lost counts
        unfollows and follows removed by a block.
      </p>
      {missingTotals ? (
        <p className="mt-8 text-xs text-text-subtle">
          {firstWithTotal
            ? `There is no running total before ${shortUtcDate(firstWithTotal.date)}. `
            : 'There is no running total for this window. '}
          It is rebuilt backwards from today&rsquo;s count, and some past losses were never recorded
          — unfollows from before loss tracking began, and followers whose accounts were deleted —
          so going further back would mean inventing a number. Gains and losses for those days are
          still shown.
        </p>
      ) : null}
      <details className="nx-card mt-12 overflow-hidden">
        <summary className="nx-focusable cursor-pointer px-16 py-12 text-sm font-medium">
          Day-by-day figures
        </summary>
        <table className="nx-table">
          <thead>
            <tr>
              <th scope="col">Date (UTC)</th>
              <th scope="col" className="text-right">
                Gained
              </th>
              <th scope="col" className="text-right">
                Lost
              </th>
              <th scope="col" className="text-right">
                Net
              </th>
              <th scope="col" className="text-right">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {days
              .slice()
              .reverse()
              .map((day) => (
                <tr key={day.date}>
                  <td>{shortUtcDate(day.date)}</td>
                  <td className="nx-num text-right">{exactCount(day.gained)}</td>
                  <td className="nx-num text-right">{exactCount(day.lost)}</td>
                  <td className="nx-num text-right">{signedCount(day.net)}</td>
                  <td className="nx-num text-right">
                    {day.total != null ? (
                      exactCount(day.total)
                    ) : (
                      <>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">Not available</span>
                      </>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
