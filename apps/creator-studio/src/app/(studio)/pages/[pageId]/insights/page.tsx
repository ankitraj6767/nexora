import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { apiOrForbidden, ApiError } from '@/lib/api';
import { compactCount, exactCount, shortDate } from '@/lib/format';
import { PageHeader, StatTile, AccessNotice } from '@/components/ui';
import type { PageInsights } from '@/lib/types';

export const metadata: Metadata = { title: 'Page insights' };

/**
 * A page's follower growth.
 *
 * The only insight the server offers, and honestly so: it is gross additions, because an unfollow
 * deletes the row and leaves nothing to count. `netGrowthOnly` carries that caveat on the wire, so the
 * chart is labelled from the data rather than from a hardcoded footnote. There is deliberately no view
 * count, no reach, and no audience demographics — none of which the platform can currently measure
 * lawfully, so none of which are invented here.
 */
export default async function PageInsightsPage({
  params,
}: {
  params: Promise<{ pageId: string }>;
}) {
  const { pageId } = await params;

  let insights: PageInsights | null;
  try {
    insights = await apiOrForbidden<PageInsights>(
      `/api/v1/pages/${encodeURIComponent(pageId)}/insights?days=30`,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  if (insights === null) {
    return (
      <>
        <PageHeader title="Page insights" />
        <AccessNotice what="this page's insights" />
      </>
    );
  }

  const series = insights.series;
  const peak = series.reduce((max, point) => Math.max(max, point.gained), 0);
  const firstPoint = series.at(0);
  const lastPoint = series.at(-1);

  return (
    <>
      <PageHeader
        title="Page insights"
        description="Follower growth over the last 30 days."
        action={
          <Link href={`/pages/${pageId}`} className="nx-btn-secondary">
            Back to page
          </Link>
        }
      />

      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-3">
        <StatTile value={insights.followerCount} label="Total followers" />
        <StatTile
          value={insights.followersGained}
          label="New followers"
          hint="in the last 30 days"
        />
        <StatTile
          value={insights.netGrowthOnly ? 'Gross' : 'Net'}
          label="Measurement"
          hint={insights.netGrowthOnly ? 'unfollows are not counted' : undefined}
        />
      </div>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Daily new followers
      </h2>

      {series.length === 0 || peak === 0 ? (
        <p className="text-sm text-text-muted">
          No new followers recorded in this window yet. New follows will appear here as a daily bar.
        </p>
      ) : (
        <div className="nx-card p-16">
          <div
            className="flex h-40 items-end gap-2"
            role="img"
            aria-label="Daily new followers bar chart"
          >
            {series.map((point) => (
              <div
                key={point.date}
                className="flex-1 rounded-sm bg-accent"
                style={{ height: `${Math.max(2, (point.gained / peak) * 100)}%` }}
                title={`${shortDate(point.date)}: ${exactCount(point.gained)} new`}
              />
            ))}
          </div>
          <div className="mt-8 flex justify-between text-xs text-text-subtle">
            <span>{firstPoint ? shortDate(firstPoint.date) : ''}</span>
            <span>peak {compactCount(peak)}/day</span>
            <span>{lastPoint ? shortDate(lastPoint.date) : ''}</span>
          </div>
        </div>
      )}

      <p className="mt-24 text-xs text-text-subtle">
        The series is in UTC. Audience demographics and post reach are intentionally not shown — the
        platform does not yet have a lawful basis to compute them, and a fabricated number would be
        worse than an absent one.
      </p>
    </>
  );
}
