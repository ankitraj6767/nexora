import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { PageHeader, StatTile, AccessNotice, ErrorNote } from '@/components/ui';
import {
  checkedPageInsights,
  validPageIdentity,
  PAGE_INSIGHTS_WINDOWS,
  selectedPageInsightsWindow,
} from './insights-receipt';
import { DailyBars } from '@/components/DailyBars';
import type { PageInsights } from '@/lib/types';

export const metadata: Metadata = { title: 'Page insights' };

/**
 * A page's follower growth.
 *
 * The only insight the server offers, and honestly so: it is gross additions, because an unfollow
 * deletes the row and leaves nothing to count. `netGrowthOnly` carries that caveat on the wire, so the
 * chart is labelled from the data rather than from a hardcoded footnote. The page insights route carries
 * no view count or reach (per-post impressions are on `GET /posts/{id}/insights`, shown on the post's own
 * screen), and there are no audience demographics, which the platform cannot measure lawfully — so none
 * of that is invented here.
 */
export default async function PageInsightsPage({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  const { pageId } = await params;

  if (!validPageIdentity(pageId)) notFound();
  const href = `/pages/${encodeURIComponent(pageId)}/insights`;
  const days = selectedPageInsightsWindow((await searchParams).days);
  if (days === null) {
    return (
      <>
        <PageHeader title="Page insights" />
        <ErrorNote message="Choose a supported follower growth period." />
        <div className="mt-12 flex flex-wrap gap-8">
          <Link href={href} className="nx-btn-primary">
            Return to last 30 days
          </Link>
          <Link href={`/pages/${pageId}`} className="nx-btn-secondary">
            Back to page
          </Link>
        </div>
      </>
    );
  }
  let insights: PageInsights | null = null;
  let denied = false;
  try {
    insights = checkedPageInsights(
      await api<unknown>(`/api/v1/pages/${encodeURIComponent(pageId)}/insights?days=${days}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      pageId,
      days,
    );
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404) notFound();
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) denied = true;
      else throw error;
    } else throw error;
  }

  if (insights === null) {
    return (
      <>
        <PageHeader title="Page insights" />
        {denied ? (
          <AccessNotice what="this page's insights" />
        ) : (
          <div className="space-y-8">
            <ErrorNote message="This page's follower insights could not be confirmed." />
            <Link href={`${href}?days=${days}`} className="nx-btn-secondary">
              Try again
            </Link>
          </div>
        )}
      </>
    );
  }

  const series = insights.series;
  const peak = series.reduce((max, point) => Math.max(max, point.gained), 0);

  return (
    <>
      <PageHeader
        title="Page insights"
        description={`Follower growth over the last ${days} days.`}
        action={
          <Link href={`/pages/${pageId}`} className="nx-btn-secondary">
            Back to page
          </Link>
        }
      />

      <form action={href} method="get" className="mb-12 flex flex-wrap items-end gap-8">
        <label className="flex flex-col gap-4 text-sm">
          Page follower growth period (UTC)
          <select name="days" defaultValue={String(days)} className="nx-input">
            {PAGE_INSIGHTS_WINDOWS.map((window) => (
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
      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-3">
        <StatTile value={insights.followerCount} label="Total followers" />
        <StatTile
          value={insights.followersGained}
          label="New followers"
          hint={`in the last ${days} days`}
        />
        <StatTile value="Gross" label="Measurement" hint="unfollows are not counted" />
      </div>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Daily new followers
      </h2>

      {peak === 0 ? (
        <p className="text-sm text-text-muted">
          No new followers recorded in this window yet. New follows will appear here as a daily bar.
        </p>
      ) : (
        /*
         * The shared chart, so this reads the same as the overview's combined series — and so it carries
         * the same visually-hidden table a screen reader reads instead of the bars.
         */
        <DailyBars
          label={`New followers per day, last ${days} days (gross additions)`}
          points={series.map((point) => ({ date: point.date, value: point.gained }))}
        />
      )}

      <p className="mt-24 text-xs text-text-subtle">
        The series is in UTC. Audience demographics are intentionally not shown — the platform does
        not yet have a lawful basis to compute them, and a fabricated number would be worse than an
        absent one. Each post&rsquo;s impressions are on its own insights screen under Content.
      </p>
    </>
  );
}
