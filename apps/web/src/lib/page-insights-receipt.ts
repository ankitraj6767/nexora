import type { PageInsights, PageReconcileReceipt, PageView } from './types';
import { pageSettingsId } from './page-settings-receipt';
import { isAssignablePageRole, type AssignablePageRole } from './page-role-receipt';
const DAY = 86_400_000;
export const PAGE_INSIGHT_WINDOWS = [7, 28, 90] as const;
export type PageInsightWindow = (typeof PAGE_INSIGHT_WINDOWS)[number];
export type PageInsightsScope = {
  pageId: string;
  viewerId: string;
  ownerId: string;
  role: AssignablePageRole;
  days: PageInsightWindow;
};
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 2147483647;
}
function midnight(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0{1,9})?Z$/.test(raw))
    return false;
  const timestamp = Date.parse(raw);
  return (
    Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0, 10) === raw.slice(0, 10)
  );
}
export function validInsightsWindow(days: unknown): days is PageInsightWindow {
  return typeof days === 'number' && (PAGE_INSIGHT_WINDOWS as readonly number[]).includes(days);
}
export function validPageInsightsScope(scope: PageInsightsScope): boolean {
  return (
    !!scope &&
    pageSettingsId(scope.pageId) &&
    pageSettingsId(scope.viewerId) &&
    pageSettingsId(scope.ownerId) &&
    isAssignablePageRole(scope.role) &&
    validInsightsWindow(scope.days)
  );
}
export function pageInsightsScope(
  page: PageView | undefined,
  pageId: string,
  actor: unknown,
  days: PageInsightWindow,
): PageInsightsScope | null {
  return pageSettingsId(pageId) &&
    page?.id === pageId &&
    pageSettingsId(actor) &&
    pageSettingsId(page.ownerUserId) &&
    isAssignablePageRole(page.viewerRole) &&
    validInsightsWindow(days)
    ? { pageId, viewerId: actor, ownerId: page.ownerUserId, role: page.viewerRole, days }
    : null;
}
/** Native UTC series only: nonnegative gross additions, exact page and selected window, no invented churn. */
export function exactPageInsights(
  raw: unknown,
  pageId: string,
  days: PageInsightWindow,
): PageInsights | null {
  const p = object(raw);
  if (
    !pageSettingsId(pageId) ||
    !validInsightsWindow(days) ||
    p?.pageId !== pageId ||
    p.netGrowthOnly !== true ||
    !midnight(p.from) ||
    !midnight(p.to) ||
    !count(p.followerCount) ||
    !count(p.followersGained) ||
    !Array.isArray(p.series) ||
    p.series.length !== days
  )
    return null;
  const start = Date.parse(p.from);
  if (Date.parse(p.to) - start !== days * DAY) return null;
  const series: PageInsights['series'] = [];
  for (const [i, value] of (p.series as unknown[]).entries()) {
    const point = object(value),
      date = new Date(start + i * DAY).toISOString().slice(0, 10);
    if (point?.date !== date || !count(point.gained)) return null;
    series.push({ date, gained: point.gained });
  }
  const sum = series.reduce((total, point) => total + point.gained, 0);
  if (!count(sum) || sum !== p.followersGained) return null;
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
export function exactReconcileReceipt(raw: unknown): PageReconcileReceipt | null {
  const receipt = object(raw);
  if (
    typeof receipt?.drift !== 'number' ||
    !Number.isInteger(receipt.drift) ||
    receipt.drift < -2147483648 ||
    receipt.drift > 2147483647 ||
    typeof receipt.alreadyCorrect !== 'boolean' ||
    receipt.alreadyCorrect !== (receipt.drift === 0)
  )
    return null;
  return { drift: receipt.drift, alreadyCorrect: receipt.alreadyCorrect };
}
