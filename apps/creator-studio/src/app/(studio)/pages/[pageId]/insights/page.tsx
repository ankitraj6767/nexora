import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { PageHeader, StatTile, AccessNotice, ErrorNote } from '@/components/ui';
import {
  checkedPageInsights,
  checkedPagePerformance,
  type PagePerformance,
  validPageIdentity,
  PAGE_INSIGHTS_WINDOWS,
  selectedPageInsightsWindow,
} from './insights-receipt';
import { DailyBars } from '@/components/DailyBars';
import type { PageInsights } from '@/lib/types';

export const metadata: Metadata = { title: 'Page insights' };

/** Two independent native, role-scoped receipts: follower additions and published-post performance. */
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
        <ErrorNote message="Choose a supported page insights period." />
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
    }
  }

  let performance: PagePerformance | null = null;
  let performanceDenied = false;
  try {
    performance = checkedPagePerformance(
      await api<unknown>(`/api/v1/creators/me/pages/${encodeURIComponent(pageId)}?days=${days}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      pageId,
    );
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      performanceDenied = error.isForbidden;
    }
  }

  const series = insights?.series ?? [];
  const peak = series.reduce((max, point) => Math.max(max, point.gained), 0);

  return (
    <>
      <PageHeader
        title="Page insights"
        description={`Follower growth and published-post performance over the selected ${days}-day period.`}
        action={
          <Link href={`/pages/${pageId}`} className="nx-btn-secondary">
            Back to page
          </Link>
        }
      />

      <form action={href} method="get" className="mb-12 flex flex-wrap items-end gap-8">
        <label className="flex flex-col gap-4 text-sm">
          Page insights period (UTC)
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
      {insights === null ? (
        <section className="mb-24">
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Follower growth
          </h2>
          {denied ? (
            <AccessNotice what="this page's follower insights" />
          ) : (
            <div className="space-y-8">
              <ErrorNote message="This page's follower insights could not be confirmed." />
              <Link href={`${href}?days=${days}`} className="nx-btn-secondary">
                Retry follower insights
              </Link>
            </div>
          )}
        </section>
      ) : (
        <section className="mb-24">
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
              No new followers recorded in this window yet. New follows will appear here as a daily
              bar.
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
        </section>
      )}
      <section aria-labelledby="page-performance-heading" className="mb-24">
        <h2
          id="page-performance-heading"
          className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted"
        >
          Published-post performance
          <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
            last {days} days, UTC
          </span>
        </h2>
        {performance ? (
          <>
            <div className="grid grid-cols-2 gap-12 sm:grid-cols-3">
              <StatTile value={performance.posts} label="Published posts" />
              <StatTile value={performance.reactions} label="Reactions" />
              <StatTile value={performance.comments} label="Comments" />
              <StatTile value={performance.shares} label="Shares" />
              <StatTile value={performance.impressions} label="Impressions" />
              <StatTile value={performance.rate} label="Interactions per 100 impressions" />
            </div>
            <p className="mt-8 text-xs text-text-subtle">
              Current totals for live posts published since the start of the selected UTC window,
              the date filter applies to publication time, not interaction time. Impressions are
              reconciled estimates, not unique people reached; the interaction ratio may exceed
              100%.
            </p>
          </>
        ) : performanceDenied ? (
          <AccessNotice what="this page's published-post performance" />
        ) : (
          <div className="space-y-8">
            <ErrorNote message="This page's published-post performance could not be confirmed." />
            <Link href={`${href}?days=${days}`} className="nx-btn-secondary">
              Retry post performance
            </Link>
          </div>
        )}
      </section>
      <p className="mt-24 text-xs text-text-subtle">
        The series is in UTC. Audience demographics are intentionally not shown — the platform does
        not yet have a lawful basis to compute them, and a fabricated number would be worse than an
        absent one. Each post&rsquo;s impressions are on its own insights screen under Content.
      </p>
    </>
  );
}
