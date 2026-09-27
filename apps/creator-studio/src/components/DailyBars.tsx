import { exactCount, shortDate } from '@/lib/format';

/**
 * A daily count as bars, with the same numbers as a table for assistive technology.
 *
 * Hand-drawn SVG, server-rendered, no chart library: one series and one axis do not justify a client
 * bundle. The SVG is `aria-hidden`; the visually-hidden table after it is what a screen reader reads, so
 * the content is the numbers rather than "image". Each bar also carries its value as a native tooltip.
 *
 * Only real points are drawn. A day absent from the series is absent from the chart — nothing is
 * interpolated, because a smoothed line through missing days is a number nobody measured.
 */
const WIDTH = 600;
const HEIGHT = 120;
const GAP = 2;

export function DailyBars({
  label,
  points,
}: {
  label: string;
  points: { date: string; value: number }[];
}) {
  const peak = points.reduce((max, point) => Math.max(max, point.value), 0);
  const barWidth = points.length === 0 ? 0 : (WIDTH - GAP * (points.length - 1)) / points.length;
  const first = points.at(0);
  const last = points.at(-1);

  return (
    <figure className="nx-card p-16">
      <figcaption className="mb-8 flex flex-wrap items-baseline justify-between gap-8 text-sm">
        <span className="font-medium text-text">{label}</span>
        <span className="text-xs text-text-subtle">peak {exactCount(peak)} a day</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="h-96 w-full"
        aria-hidden="true"
        focusable="false"
      >
        {points.map((point, index) => {
          const height = peak === 0 ? 1 : Math.max(1, (point.value / peak) * (HEIGHT - 4));
          return (
            <rect
              key={point.date}
              x={index * (barWidth + GAP)}
              y={HEIGHT - height}
              width={barWidth}
              height={height}
              className="fill-accent"
            >
              <title>{`${shortDate(point.date)}: ${exactCount(point.value)}`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="mt-8 flex justify-between text-xs text-text-subtle" aria-hidden="true">
        <span>{first ? shortDate(first.date) : ''}</span>
        <span>{last ? shortDate(last.date) : ''}</span>
      </div>
      <table className="sr-only">
        <caption>{label}, by day (UTC)</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Count</th>
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.date}>
              <td>{shortDate(point.date)}</td>
              <td>{exactCount(point.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
