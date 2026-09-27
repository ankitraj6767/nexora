import type { MetricPoint } from '@/lib/types';

/**
 * A daily series as a bar chart, with the numbers as a table for assistive technology.
 *
 * <h2>SVG by hand, not a chart library</h2>
 * One series, one axis, daily bars. A library would add a client bundle, a theme to keep in step with
 * the design tokens, and an accessibility story of its own to audit — for a picture this simple. This is
 * a server component: no JavaScript ships for it.
 *
 * <h2>The picture is decorative; the table is the content</h2>
 * The SVG is `aria-hidden` and the same points are rendered as a visually-hidden table directly after
 * it, so a screen reader reads dates and values rather than "image". Sighted readers get each bar's value
 * in a native tooltip and the range printed under the chart. The summary line (latest, low, high) is
 * ordinary text, visible to both.
 *
 * <h2>Only the undifferentiated total</h2>
 * Points carry a `dimension`; `"all"` is the platform-wide figure. Breakdowns would need a legend and a
 * decision about which dimensions to show, and a dashboard that silently summed them would double-count.
 */
const WIDTH = 600;
const HEIGHT = 120;
const GAP = 2;

const format = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export function SeriesChart({
  label,
  points,
  unit,
}: {
  label: string;
  points: MetricPoint[];
  /** Appended to values in the summary and table, e.g. "per 1k". */
  unit?: string;
}) {
  const series = points
    .filter((point) => point.dimension === 'all')
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  if (series.length === 0) {
    return (
      <p className="text-sm text-text-muted">
        No {label} rows in this window. The daily rollup has not written any yet — which is not the
        same as zero.
      </p>
    );
  }

  const values = series.map((point) => Number(point.value));
  const max = Math.max(...values, 0);
  const min = Math.min(...values);
  const latest = series.at(-1);
  const barWidth = (WIDTH - GAP * (series.length - 1)) / series.length;
  const suffix = unit ? ` ${unit}` : '';

  return (
    <figure className="space-y-8">
      <figcaption className="flex flex-wrap items-baseline gap-12 text-sm">
        <span className="font-medium text-text">{label}</span>
        {latest ? (
          <span className="text-text-muted">
            latest <span className="nx-num text-text">{format.format(Number(latest.value))}</span>
            {suffix} on {latest.date}
          </span>
        ) : null}
        <span className="text-xs text-text-subtle">
          low {format.format(min)} · high {format.format(max)}
          {suffix}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="h-80 w-full rounded-md bg-surface-sunken"
        aria-hidden="true"
        focusable="false"
      >
        {series.map((point, index) => {
          const value = Number(point.value);
          // A zero-height bar is invisible, and a real zero is information; give it a hairline.
          const height = max === 0 ? 1 : Math.max(1, (value / max) * (HEIGHT - 4));
          return (
            <rect
              key={`${point.date}-${index}`}
              x={index * (barWidth + GAP)}
              y={HEIGHT - height}
              width={barWidth}
              height={height}
              className="fill-accent"
            >
              <title>{`${point.date}: ${format.format(value)}${suffix}`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="flex justify-between text-xs text-text-subtle" aria-hidden="true">
        <span>{series[0]?.date}</span>
        <span>{latest?.date}</span>
      </div>
      <table className="sr-only">
        <caption>{label}, daily, UTC</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Value</th>
            <th scope="col">Sample size</th>
          </tr>
        </thead>
        <tbody>
          {series.map((point, index) => (
            <tr key={`${point.date}-${index}`}>
              <td>{point.date}</td>
              <td>
                {format.format(Number(point.value))}
                {suffix}
              </td>
              <td>{point.sampleSize ?? 'not actor-scoped'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
