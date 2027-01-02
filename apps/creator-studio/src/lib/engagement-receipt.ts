import { api, ApiError, redirectUnauthenticated } from './api';
import type { CreatorEngagementSeries, EngagementPoint } from './types';
const DAY = 86_400_000;
export const ENGAGEMENT_WINDOW = 30;
export const ENGAGEMENT_WINDOWS = [7, 30, 90] as const;
export type EngagementWindow = (typeof ENGAGEMENT_WINDOWS)[number];

export function selectedEngagementWindow(raw: unknown): EngagementWindow | null {
  if (raw === undefined) return ENGAGEMENT_WINDOW;
  return ENGAGEMENT_WINDOWS.find((window) => String(window) === raw) ?? null;
}
const MAX_POSTS = 500;
const metrics = ['reactions', 'comments', 'shares', 'impressions'] as const;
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
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === raw;
}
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
  window: EngagementWindow = ENGAGEMENT_WINDOW,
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
export type EngagementRead =
  | { status: 'ready'; series: CreatorEngagementSeries }
  | { status: 'denied' | 'unavailable' };
export async function readEngagementSeries(
  window: EngagementWindow = ENGAGEMENT_WINDOW,
): Promise<EngagementRead> {
  try {
    const series = checkedEngagementSeries(
      await api<unknown>(`/api/v1/creators/me/engagement/series?days=${window}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      window,
    );
    return series ? { status: 'ready', series } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthenticated) await redirectUnauthenticated();
    if (error instanceof ApiError && error.isForbidden) return { status: 'denied' };
    return { status: 'unavailable' };
  }
}
