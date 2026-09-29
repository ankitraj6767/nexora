import { DailyBars } from '@/components/DailyBars';
import { StatTile } from '@/components/ui';
import { exactCount } from '@/lib/format';
import type { CreatorEngagementSeries, EngagementPoint } from '@/lib/types';

type Metric = keyof Omit<EngagementPoint, 'date'>;

const METRICS: { key: Metric; label: string }[] = [
  { key: 'reactions', label: 'Reactions' },
  { key: 'comments', label: 'Comments' },
  { key: 'shares', label: 'Shares' },
  { key: 'impressions', label: 'Impressions' },
];

/**
 * Daily engagement on the creator's own posts, from `GET /creators/me/engagement/series`.
 *
 * Four small charts rather than one stacked chart: impressions run two or three orders of magnitude above the
 * other three, so on a shared axis reactions, comments and shares would be flat lines. Each chart is
 * `DailyBars`, which already carries a screen-reader table of the same numbers.
 *
 * Every caveat the server states is shown, because each changes how the numbers read: activity is counted on the
 * day it happened, removed reactions and deleted comments drop out, impressions were only counted per day from
 * when that started, and a very large back catalogue is capped.
 *
 * @param compact renders two charts per row at every width above mobile, for the content page
 */
export function EngagementPanel({
  series,
  compact = false,
}: {
  series: CreatorEngagementSeries;
  compact?: boolean;
}) {
  const windowDays = series.days.length;
  return (
    <section aria-labelledby="engagement-heading" className="mb-24">
      <h2
        id="engagement-heading"
        className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted"
      >
        Engagement per day
        <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
          last {windowDays} {windowDays === 1 ? 'day' : 'days'}, UTC
        </span>
      </h2>

      <div className="mb-12 grid grid-cols-2 gap-12 sm:grid-cols-4">
        {METRICS.map((metric) => (
          <StatTile
            key={metric.key}
            value={series.totals[metric.key]}
            label={metric.label}
            hint={`${exactCount(series.totals[metric.key])} in total`}
          />
        ))}
      </div>

      <div className={`grid gap-12 ${compact ? 'sm:grid-cols-2' : 'md:grid-cols-2'}`}>
        {METRICS.map((metric) => (
          <DailyBars
            key={metric.key}
            label={`${metric.label} per day`}
            points={series.days.map((day) => ({ date: day.date, value: day[metric.key] }))}
          />
        ))}
      </div>

      <p className="mt-8 text-xs text-text-subtle">
        Counted on the day each thing happened, across your own posts (including posts you published
        as a page). Reactions that were later removed and comments that were deleted, held or hidden
        are not counted. Impressions are counted per day only from when daily counting started, so
        earlier days show none.
        {series.postsTruncated
          ? ` Reactions, comments and shares cover your ${exactCount(series.postsCovered)} most recent posts.`
          : ''}
      </p>
    </section>
  );
}
