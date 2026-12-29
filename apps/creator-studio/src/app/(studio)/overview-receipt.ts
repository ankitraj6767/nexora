import type { DailyPoint } from '@/lib/series';
import type { PageInsights } from '@/lib/types';
import { MANAGED_PAGE_LIMIT, availableCount, followerRelationships } from '@/lib/audience-summary';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function uuid(raw: unknown): raw is string {
  return typeof raw === 'string' && UUID.test(raw);
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
export function checkedRecentEngagement(
  raw: unknown,
  viewerId: unknown,
): { posts: number; reactions: number; comments: number; shares: number } | null {
  if (!uuid(viewerId) || !Array.isArray(raw) || raw.length > 20) return null;
  const seen = new Set<string>();
  const results = { posts: 0, reactions: 0, comments: 0, shares: 0 };
  for (const value of raw as unknown[]) {
    const p = object(value);
    if (
      !p ||
      !uuid(p.id) ||
      seen.has(p.id.toLowerCase()) ||
      p.isOwn !== true ||
      (p.authorId != null && p.authorId !== viewerId) ||
      (p.state != null && p.state !== 'PUBLISHED') ||
      !count(p.reactionCount) ||
      !count(p.commentCount) ||
      !count(p.shareCount)
    )
      return null;
    seen.add(p.id.toLowerCase());
    results.posts++;
    results.reactions += p.reactionCount;
    results.comments += p.commentCount;
    results.shares += p.shareCount;
    if (
      !Number.isSafeInteger(results.reactions) ||
      !Number.isSafeInteger(results.comments) ||
      !Number.isSafeInteger(results.shares)
    )
      return null;
  }
  return results;
}
export function checkedManagedPages(
  raw: unknown,
): { ids: string[]; pageCount: number; followers: number | null } | null {
  const r = object(raw);
  if (!Array.isArray(r?.items) || r.items.length > MANAGED_PAGE_LIMIT) return null;
  const ids: string[] = [];
  const counts: (number | null)[] = [];
  for (const value of r.items as unknown[]) {
    const p = object(value);
    if (!uuid(p?.id) || ids.includes(p.id.toLowerCase())) return null;
    ids.push(p.id.toLowerCase());
    counts.push(availableCount(p.followerCount));
  }
  return { ids, pageCount: ids.length, followers: followerRelationships(counts) };
}
/** Midnight can occur during fanout. Never sum different 30-day windows into one falsely labelled chart. */
export function alignedPageGains(
  entries: readonly (PageInsights | null)[],
): { covered: number; points: DailyPoint[] } | null {
  const valid = entries.filter((v): v is PageInsights => v !== null);
  if (!valid.length) return { covered: 0, points: [] };
  const latest = valid.reduce((a, b) => (Date.parse(b.to) > Date.parse(a.to) ? b : a));
  const aligned = valid.filter(
    (v) =>
      Date.parse(v.from) === Date.parse(latest.from) && Date.parse(v.to) === Date.parse(latest.to),
  );
  const points: DailyPoint[] = [];
  for (const [i, point] of latest.series.entries()) {
    let value = 0;
    for (const insight of aligned) {
      const sameDay = insight.series[i];
      if (sameDay?.date !== point.date) return null;
      value += sameDay.gained;
      if (!Number.isSafeInteger(value)) return null;
    }
    points.push({ date: point.date, value });
  }
  return { covered: aligned.length, points };
}

/** Native PagePerformance.Totals counts interactions per impression, not a bounded viewer fraction. */
export function pageEngagementRate(raw: unknown): string {
  const totals = object(raw);
  if (
    !totals ||
    !count(totals.reactions) ||
    !count(totals.comments) ||
    !count(totals.shares) ||
    !count(totals.impressions)
  )
    return 'Not available';
  const interactions = totals.reactions + totals.comments + totals.shares;
  if (!Number.isSafeInteger(interactions)) return 'Not available';
  if (totals.impressions === 0)
    return totals.engagementRate == null ? 'No impressions' : 'Not available';
  const rate = totals.engagementRate;
  if (
    typeof rate !== 'number' ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate !== interactions / totals.impressions
  )
    return 'Not available';
  return `${(rate * 100).toFixed(1)}%`;
}
