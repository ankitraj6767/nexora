import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { MANAGED_PAGE_LIMIT } from '@/lib/audience-summary';
import type { PageState } from '@/lib/types';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import { checkedPageDetails } from './[pageId]/page-read';
import { instantKey } from '../content/scheduled/scheduled-receipt';
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
export interface ListedManagedPage {
  id: string;
  name: string;
  slug: string;
  state: PageState;
  verified: boolean;
  followerCount: number;
  createdAt: string;
  viewerRole: 'ADMIN' | 'EDITOR' | 'ANALYST';
}
export function checkedManagedPagesList(raw: unknown, actor: string): ListedManagedPage[] | null {
  const envelope = object(raw);
  // The actual mine endpoint is a bounded snapshot, not keyset paging. A continuation is not
  // part of its native contract and must never be turned into a forged navigation link.
  if (
    !isUuid(actor) ||
    !Array.isArray(envelope?.items) ||
    envelope.items.length > MANAGED_PAGE_LIMIT ||
    envelope.nextCursor != null ||
    (envelope.totalCount != null &&
      (!count(envelope.totalCount) || envelope.totalCount < envelope.items.length))
  )
    return null;
  const rows: ListedManagedPage[] = [];
  const seen = new Set<string>();
  for (const value of envelope.items as unknown[]) {
    const rawPage = object(value);
    if (
      !isUuid(rawPage?.id) ||
      seen.has(rawPage.id.toLowerCase()) ||
      typeof rawPage.createdAt !== 'string' ||
      !instantKey(rawPage.createdAt)
    )
      return null;
    const page = checkedPageDetails(rawPage, rawPage.id, actor);
    if (!page?.viewerRole) return null;
    seen.add(page.id.toLowerCase());
    rows.push({
      id: page.id,
      name: page.name,
      slug: page.slug,
      state: page.state,
      verified: page.verified,
      followerCount: page.followerCount,
      createdAt: rawPage.createdAt,
      viewerRole: page.viewerRole,
    });
  }
  return rows;
}
export type Read<T> = { status: 'ready'; value: T } | { status: 'denied' | 'unavailable' };
export interface OwnScope {
  actor: string;
  followers: number | null;
}
const read = { expectedStatus: 200, cache: 'no-store' as const };
export async function readOwnScope(): Promise<Read<OwnScope>> {
  try {
    const raw = object(await api<unknown>('/api/v1/users/me', read));
    const actor = ownAuthorId(raw);
    return actor && raw
      ? {
          status: 'ready',
          value: { actor, followers: count(raw.followerCount) ? raw.followerCount : null },
        }
      : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
export async function readManagedPages(actor: string): Promise<Read<ListedManagedPage[]>> {
  if (!isUuid(actor)) return { status: 'unavailable' };
  try {
    const rows = checkedManagedPagesList(
      await api<unknown>(`/api/v1/pages/mine?limit=${MANAGED_PAGE_LIMIT}`, read),
      actor,
    );
    return rows !== null ? { status: 'ready', value: rows } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
export async function readOwnManagedPages(): Promise<Read<ListedManagedPage[]>> {
  const own = await readOwnScope();
  return own.status === 'ready' ? readManagedPages(own.value.actor) : { status: own.status };
}
