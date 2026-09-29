/**
 * Pure helpers for the studio's daily series: bucketing several series into one by day, and the bar
 * scaling `DailyBars` draws with.
 *
 * Kept free of `next/*` and React so the unit suite covers them directly. Dates are the server's UTC
 * `YYYY-MM-DD` strings, which sort chronologically as text, so no `Date` is constructed and no local
 * time zone can shift a point onto the neighbouring day.
 */

/** One day's count, as every chart in the studio takes it. */
export interface DailyPoint {
  date: string;
  value: number;
}

/**
 * Several daily series summed into one, oldest first.
 *
 * Only days that appear in at least one input appear in the output: a day no series reported is absent,
 * not zero, because "nothing measured" and "measured nothing" are different claims (see `DailyBars`).
 * A value that is not a finite number counts as nothing for that series rather than poisoning the day.
 */
export function sumByDate(series: readonly (readonly DailyPoint[])[]): DailyPoint[] {
  const byDate = new Map<string, number>();
  for (const points of series) {
    for (const point of points) {
      const value = Number.isFinite(point.value) ? point.value : 0;
      byDate.set(point.date, (byDate.get(point.date) ?? 0) + value);
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, value]) => ({ date, value }));
}

/** The largest value in a series, or 0 for an empty one. Never negative, so it is safe as a scale. */
export function seriesPeak(points: readonly DailyPoint[]): number {
  return points.reduce((max, point) => Math.max(max, point.value), 0);
}

/**
 * A bar's drawn height for `value` against `peak` in a chart `max` units tall.
 *
 * At least 1 so a zero day is still a visible sliver (and its tooltip reachable); a flat all-zero series
 * draws every bar at 1 instead of dividing by zero.
 */
export function barHeight(value: number, peak: number, max: number): number {
  if (peak <= 0) {
    return 1;
  }
  return Math.max(1, (Math.max(0, value) / peak) * max);
}
