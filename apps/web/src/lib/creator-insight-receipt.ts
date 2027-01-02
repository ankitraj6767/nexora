/** Exact owner-only Creator series receipts, aligned with the existing Studio validation. */
export type FollowerSeriesDay = {
  date: string;
  gained: number;
  lost: number;
  net: number;
  total?: number;
};
export type CreatorFollowerSeries = {
  from: string;
  to: string;
  followers: number;
  days: FollowerSeriesDay[];
};
export type EngagementPoint = {
  reactions: number;
  comments: number;
  shares: number;
  impressions: number;
};
export type CreatorEngagementSeries = {
  from: string;
  to: string;
  postsCovered: number;
  postsTruncated: boolean;
  totals: EngagementPoint;
  days: (EngagementPoint & { date: string })[];
};
const DAY = 86_400_000;
export const INSIGHT_WINDOW = 30;
export const INSIGHT_WINDOWS = [7, 30, 90] as const;
export type InsightWindow = (typeof INSIGHT_WINDOWS)[number];

export function selectedInsightWindow(raw: unknown): InsightWindow | null {
  if (raw === undefined) return INSIGHT_WINDOW;
  return INSIGHT_WINDOWS.find((window) => String(window) === raw) ?? null;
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
  window: InsightWindow = INSIGHT_WINDOW,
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

const MAX_POSTS = 500;
const metrics = ['reactions', 'comments', 'shares', 'impressions'] as const;
function point(raw: unknown): EngagementPoint | null {
  const r = object(raw);
  if (!r || !count(r.reactions) || !count(r.comments) || !count(r.shares) || !count(r.impressions))
    return null;
  return {
    reactions: r.reactions,
    comments: r.comments,
    shares: r.shares,
    impressions: r.impressions,
  };
}
export function checkedEngagementSeries(
  raw: unknown,
  window: InsightWindow = INSIGHT_WINDOW,
): CreatorEngagementSeries | null {
  const r = object(raw);
  if (
    !r ||
    !date(r.from) ||
    !date(r.to) ||
    !count(r.postsCovered) ||
    r.postsCovered > MAX_POSTS ||
    r.postsTruncated !== (r.postsCovered === MAX_POSTS) ||
    !Array.isArray(r.days) ||
    r.days.length !== window
  )
    return null;
  const start = Date.parse(r.from);
  if (Date.parse(r.to) - start !== (window - 1) * DAY) return null;
  const totals = point(r.totals);
  if (!totals || object(r.totals)?.date != null) return null;
  const days: CreatorEngagementSeries['days'] = [];
  const sum: EngagementPoint = { reactions: 0, comments: 0, shares: 0, impressions: 0 };
  for (const [i, raw] of (r.days as unknown[]).entries()) {
    const expected = new Date(start + i * DAY).toISOString().slice(0, 10);
    const counts = point(raw);
    if (!counts || object(raw)?.date !== expected) return null;
    for (const metric of metrics) {
      sum[metric] += counts[metric];
      if (!Number.isSafeInteger(sum[metric])) return null;
    }
    days.push({ ...counts, date: expected });
  }
  if (metrics.some((metric) => sum[metric] !== totals[metric])) return null;
  return {
    from: r.from,
    to: r.to,
    postsCovered: r.postsCovered,
    postsTruncated: r.postsTruncated,
    totals,
    days,
  };
}
