import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { TransparencyReportSummary } from '@/lib/types';
import { isUuid, isoDate } from '@/lib/validate';

const LIMIT = 50;
type SummaryPage = { items: TransparencyReportSummary[]; nextCursor: string | null };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const cursorValue = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(v);
export function reportCursor(raw: string | string[] | undefined): string | undefined | null {
  if (raw === undefined) return undefined;
  return cursorValue(raw) ? raw : null;
}
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
export function checkedReportList(raw: unknown, cursor?: string): SummaryPage | null {
  const page = object(raw);
  if (
    (cursor !== undefined && !cursorValue(cursor)) ||
    page?.totalCount !== null ||
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    (page.nextCursor !== null && (!cursorValue(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: TransparencyReportSummary[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of page.items as unknown[]) {
    const r = object(value),
      generated = instant(r?.generatedAt),
      published = instant(r?.publishedAt);
    if (
      !r ||
      typeof r.id !== 'string' ||
      !isUuid(r.id) ||
      seen.has(r.id.toLowerCase()) ||
      typeof r.periodStart !== 'string' ||
      !isoDate(r.periodStart) ||
      typeof r.periodEnd !== 'string' ||
      !isoDate(r.periodEnd) ||
      r.periodStart > r.periodEnd ||
      (Date.parse(r.periodEnd) - Date.parse(r.periodStart)) / 86400000 > 366 ||
      !generated ||
      typeof r.generatedAt !== 'string' ||
      r.periodEnd >= generated.slice(0, 10) ||
      (r.status !== 'DRAFT' && r.status !== 'PUBLISHED') ||
      (r.status === 'DRAFT'
        ? r.publishedAt != null
        : !published || published < generated || typeof r.publishedAt !== 'string')
    )
      return null;
    const key = generated + r.id.toLowerCase();
    if (prior !== null && key >= prior) return null;
    prior = key;
    seen.add(r.id.toLowerCase());
    // Summary only; never project report body or actor fields from a list.
    items.push({
      id: r.id,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      status: r.status,
      generatedAt: r.generatedAt,
      publishedAt: typeof r.publishedAt === 'string' ? r.publishedAt : null,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readReportList(cursor?: string | null): Promise<Read<SummaryPage>> {
  if (cursor !== undefined && !cursorValue(cursor))
    return { status: 'error', message: 'Invalid report page. Return to the first page.' };
  const query = new URLSearchParams({ limit: String(LIMIT) });
  if (cursor !== undefined) query.set('cursor', cursor);
  try {
    const data = checkedReportList(
      await api<unknown>('/api/v1/admin/transparency-reports?' + query.toString(), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      cursor,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed report list. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The report list is unavailable. Try again.' };
  }
}
