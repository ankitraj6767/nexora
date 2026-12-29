import type { CreatorFollowerSeries, FollowerSeriesDay } from '@/lib/types';
const DAY = 86_400_000;
export const FOLLOWER_WINDOW = 30;
export const FOLLOWER_WINDOWS = [7, 30, 90] as const;
export type FollowerWindow = (typeof FOLLOWER_WINDOWS)[number];

export function selectedFollowerWindow(raw: unknown): FollowerWindow | null {
  if (raw === undefined) return FOLLOWER_WINDOW;
  return FOLLOWER_WINDOWS.find((window) => String(window) === raw) ?? null;
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function date(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const time = Date.parse(`${raw}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === raw;
}
/** The service walks newest-first from the live count. Once it cannot reconstruct a total, every earlier total is absent. */
export function checkedFollowerSeries(
  raw: unknown,
  window: FollowerWindow = FOLLOWER_WINDOW,
): CreatorFollowerSeries | null {
  const r = object(raw);
  if (
    !r ||
    !date(r.from) ||
    !date(r.to) ||
    !count(r.followers) ||
    !Array.isArray(r.days) ||
    r.days.length !== window
  )
    return null;
  const from = Date.parse(r.from);
  if (Date.parse(r.to) - from !== (window - 1) * DAY) return null;
  const days: FollowerSeriesDay[] = [];
  let gains = 0,
    losses = 0;
  for (const [i, raw] of (r.days as unknown[]).entries()) {
    const p = object(raw),
      expected = new Date(from + i * DAY).toISOString().slice(0, 10);
    if (
      p?.date !== expected ||
      !count(p.gained) ||
      !count(p.lost) ||
      p.net !== p.gained - p.lost ||
      (p.total != null && !count(p.total))
    )
      return null;
    gains += p.gained;
    losses += p.lost;
    if (!Number.isSafeInteger(gains) || !Number.isSafeInteger(losses)) return null;
    days.push({
      date: expected,
      gained: p.gained,
      lost: p.lost,
      net: p.gained - p.lost,
      total: typeof p.total === 'number' ? p.total : undefined,
    });
  }
  let running = r.followers,
    reconstructable = true;
  for (let i = days.length - 1; i >= 0; i--) {
    const point = days[i];
    if (!point) return null;
    reconstructable = reconstructable && running >= 0;
    if (reconstructable ? point.total !== running : point.total !== undefined) return null;
    running -= point.net;
    if (!Number.isSafeInteger(running)) return null;
  }
  return { from: r.from, to: r.to, followers: r.followers, days };
}
