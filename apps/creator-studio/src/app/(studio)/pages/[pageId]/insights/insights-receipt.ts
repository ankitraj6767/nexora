import type { PageInsights } from '@/lib/types';
import { pageEngagementRate } from '../../../overview-receipt';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;
export const PAGE_INSIGHTS_DAYS = 30;
export const PAGE_INSIGHTS_WINDOWS = [7, 30, 90] as const;
type PageInsightsWindow = (typeof PAGE_INSIGHTS_WINDOWS)[number];
export function selectedPageInsightsWindow(raw: unknown): PageInsightsWindow | null {
  if (raw === undefined) return PAGE_INSIGHTS_DAYS;
  return PAGE_INSIGHTS_WINDOWS.find((window) => String(window) === raw) ?? null;
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function midnight(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0{1,9})?Z$/.test(raw))
    return false;
  const time = Date.parse(raw);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === raw.slice(0, 10);
}
export function validPageIdentity(raw: unknown): raw is string {
  return typeof raw === 'string' && UUID.test(raw);
}
export function checkedPageInsights(
  raw: unknown,
  pageId: string,
  window: PageInsightsWindow = PAGE_INSIGHTS_DAYS,
): PageInsights | null {
  const p = object(raw);
  // The current API has no unfollow history: only gross additions are measurable.
  if (
    !validPageIdentity(pageId) ||
    p?.pageId !== pageId.toLowerCase() ||
    p.netGrowthOnly !== true ||
    !midnight(p.from) ||
    !midnight(p.to) ||
    !count(p.followerCount) ||
    !count(p.followersGained) ||
    !Array.isArray(p.series) ||
    p.series.length !== window
  )
    return null;
  const start = Date.parse(p.from);
  if (Date.parse(p.to) - start !== window * DAY) return null;
  const series: PageInsights['series'] = [];
  for (const [i, raw] of (p.series as unknown[]).entries()) {
    const point = object(raw);
    const expectedDate = new Date(start + i * DAY).toISOString().slice(0, 10);
    if (point?.date !== expectedDate || !count(point.gained)) return null;
    series.push({ date: expectedDate, gained: point.gained });
  }
  const sum = series.reduce((total, point) => total + point.gained, 0);
  if (!Number.isSafeInteger(sum) || sum !== p.followersGained) return null;
  return {
    pageId: p.pageId,
    from: p.from,
    to: p.to,
    followerCount: p.followerCount,
    followersGained: p.followersGained,
    netGrowthOnly: true,
    series,
  };
}

export interface PagePerformance {
  posts: number;
  reactions: number;
  comments: number;
  shares: number;
  impressions: number;
  rate: string;
}
/** The native PageLine has no window echo. The caller must request exactly the selected days. */
export function checkedPagePerformance(raw: unknown, pageId: string): PagePerformance | null {
  const p = object(raw);
  const metrics = object(p?.performance);
  if (
    !validPageIdentity(pageId) ||
    p?.pageId !== pageId.toLowerCase() ||
    (p.role !== 'ADMIN' && p.role !== 'EDITOR' && p.role !== 'ANALYST') ||
    (p.state !== 'DRAFT' && p.state !== 'PUBLISHED' && p.state !== 'UNPUBLISHED') ||
    typeof p.canPublish !== 'boolean' ||
    p.canPublish !== (p.state === 'PUBLISHED' && p.role !== 'ANALYST') ||
    !metrics ||
    !count(metrics.posts) ||
    !count(metrics.reactions) ||
    !count(metrics.comments) ||
    !count(metrics.shares) ||
    !count(metrics.impressions)
  )
    return null;
  const rate = pageEngagementRate(metrics);
  if (
    rate === 'Not available' ||
    (metrics.posts === 0 &&
      (metrics.reactions !== 0 ||
        metrics.comments !== 0 ||
        metrics.shares !== 0 ||
        metrics.impressions !== 0))
  )
    return null;
  return {
    posts: metrics.posts,
    reactions: metrics.reactions,
    comments: metrics.comments,
    shares: metrics.shares,
    impressions: metrics.impressions,
    rate,
  };
}
