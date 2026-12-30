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
export type ManagedPage = { items: ListedManagedPage[]; nextCursor: string | null };
function validCursor(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(raw);
}
export function checkedManagedPage(
  raw: unknown,
  actor: string,
  requested?: string,
): ManagedPage | null {
  const envelope = object(raw);
  // The native cursor is opaque. Grant ordering is server-defined, not page creation time.
  if (
    !isUuid(actor) ||
    !Array.isArray(envelope?.items) ||
    envelope.items.length > MANAGED_PAGE_LIMIT ||
    (envelope.nextCursor != null &&
      (!validCursor(envelope.nextCursor) || envelope.nextCursor === requested)) ||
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
  return {
    items: rows,
    nextCursor: typeof envelope.nextCursor === 'string' ? envelope.nextCursor : null,
  };
}
/** Bounded first-page aggregate for Audience, not a complete directory. */
export function checkedManagedPagesList(raw: unknown, actor: string): ListedManagedPage[] | null {
  return checkedManagedPage(raw, actor)?.items ?? null;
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
type ManagedPageRead = Read<ManagedPage> | { status: 'invalid' };
async function readManagedPage(actor: string, cursor?: unknown): Promise<ManagedPageRead> {
  if (cursor !== undefined && !validCursor(cursor)) return { status: 'invalid' };
  if (!isUuid(actor)) return { status: 'unavailable' };
  try {
    const query = new URLSearchParams({ limit: String(MANAGED_PAGE_LIMIT) });
    if (typeof cursor === 'string') query.set('cursor', cursor);
    const page = checkedManagedPage(
      await api<unknown>(`/api/v1/pages/mine?${query}`, read),
      actor,
      cursor,
    );
    return page !== null ? { status: 'ready', value: page } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 400 && error.code === 'INVALID_CURSOR') return { status: 'invalid' };
    }
    return { status: 'unavailable' };
  }
}
export async function readManagedPages(actor: string): Promise<Read<ListedManagedPage[]>> {
  const result = await readManagedPage(actor);
  return result.status === 'ready'
    ? { status: 'ready', value: result.value.items }
    : { status: result.status === 'invalid' ? 'unavailable' : result.status };
}
export async function readOwnManagedPages(cursor?: unknown): Promise<ManagedPageRead> {
  if (cursor !== undefined && !validCursor(cursor)) return { status: 'invalid' };
  const own = await readOwnScope();
  return own.status === 'ready' ? readManagedPage(own.value.actor, cursor) : { status: own.status };
}
