import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid } from './post-receipt';
import type { PublishablePage } from './Composer';

const DASHBOARD_PAGE_LIMIT = 25;
const read = { expectedStatus: 200, cache: 'no-store' } as const;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
export function checkedPublishablePages(raw: unknown): PublishablePage[] | null {
  const dashboard = object(raw);
  if (
    !dashboard ||
    !Array.isArray(dashboard.pages) ||
    dashboard.pages.length > DASHBOARD_PAGE_LIMIT
  )
    return null;
  const seen = new Set<string>(),
    result: PublishablePage[] = [];
  for (const value of dashboard.pages as unknown[]) {
    const page = object(value);
    if (
      !page ||
      !isUuid(page.pageId) ||
      seen.has(page.pageId.toLowerCase()) ||
      typeof page.name !== 'string' ||
      !page.name.trim() ||
      typeof page.slug !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(page.slug) ||
      (page.role !== 'ADMIN' && page.role !== 'EDITOR' && page.role !== 'ANALYST') ||
      (page.state !== 'PUBLISHED' && page.state !== 'DRAFT' && page.state !== 'UNPUBLISHED') ||
      typeof page.canPublish !== 'boolean' ||
      (page.canPublish === true && (page.state !== 'PUBLISHED' || page.role === 'ANALYST'))
    )
      return null;
    seen.add(page.pageId.toLowerCase());
    if (page.canPublish === true) result.push({ pageId: page.pageId, name: page.name });
  }
  return result;
}
export async function readPublishablePages(
  actor: string | null,
): Promise<{ status: 'ready'; pages: PublishablePage[] } | { status: 'denied' | 'unavailable' }> {
  if (!isUuid(actor)) return { status: 'unavailable' };
  try {
    const pages = checkedPublishablePages(
      await api<unknown>('/api/v1/creators/me/dashboard?days=1', read),
    );
    return pages !== null ? { status: 'ready', pages } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
