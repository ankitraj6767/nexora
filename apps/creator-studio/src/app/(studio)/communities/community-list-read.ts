import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid } from '../content/post-receipt';
import { readOwnScope } from '../pages/managed-pages-read';
import {
  checkedCommunity,
  checkedJoinQueue,
  checkedHeldQueue,
  QUEUE_LIMIT,
} from './[communityId]/community-read';
const LIST_LIMIT = 50;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
type CommunityRow = NonNullable<ReturnType<typeof checkedCommunity>> & { quarantined: boolean };
type CommunityPage = { items: CommunityRow[]; nextCursor: string | null };
function validCursor(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(raw);
}
export function checkedCommunityPage(
  raw: unknown,
  actor: string,
  requested?: string,
): CommunityPage | null {
  const p = object(raw);
  if (
    !isUuid(actor) ||
    !Array.isArray(p?.items) ||
    p.items.length > LIST_LIMIT ||
    (p.nextCursor != null && (!validCursor(p.nextCursor) || p.nextCursor === requested)) ||
    (p.totalCount != null &&
      (typeof p.totalCount !== 'number' ||
        !Number.isSafeInteger(p.totalCount) ||
        p.totalCount < p.items.length))
  )
    return null;
  const rows: CommunityRow[] = [];
  const seen = new Set<string>();
  for (const item of p.items as unknown[]) {
    const value = object(item);
    if (
      !isUuid(value?.id) ||
      seen.has(value.id.toLowerCase()) ||
      typeof value.quarantined !== 'boolean'
    )
      return null;
    const community = checkedCommunity(value, value.id, actor);
    if (!community?.viewerRole) return null;
    seen.add(community.id.toLowerCase());
    rows.push({ ...community, quarantined: value.quarantined });
  }
  return { items: rows, nextCursor: typeof p.nextCursor === 'string' ? p.nextCursor : null };
}
export function checkedCommunityList(raw: unknown, actor: string): CommunityRow[] | null {
  return checkedCommunityPage(raw, actor)?.items ?? null;
}
export type QueueCount =
  | { status: 'ready'; visible: number; more: boolean }
  | { status: 'denied' | 'unavailable' };
interface ManagedCommunityRow {
  community: CommunityRow;
  requests: QueueCount;
  pending: QueueCount;
}
export type CommunityListRead =
  | {
      status: 'ready';
      rows: ManagedCommunityRow[];
      memberOnly: number;
      listed: number;
      memberSum: number | null;
      nextCursor: string | null;
    }
  | { status: 'denied' | 'unavailable' | 'invalid' };
const read = { expectedStatus: 200, cache: 'no-store' as const };
async function queue(
  path: string,
  check: (raw: unknown) => { visible: number; more: boolean } | null,
): Promise<QueueCount> {
  try {
    const count = check(await api<unknown>(path, read));
    return count ? { status: 'ready', ...count } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
export function memberSum(rows: readonly Pick<CommunityRow, 'memberCount'>[]): number | null {
  let sum = 0;
  for (const row of rows) {
    sum += row.memberCount;
    if (!Number.isSafeInteger(sum)) return null;
  }
  return sum;
}
export async function readCommunityList(cursor?: unknown): Promise<CommunityListRead> {
  if (cursor !== undefined && !validCursor(cursor)) return { status: 'invalid' };
  const own = await readOwnScope();
  if (own.status !== 'ready') return { status: own.status };
  const actor = own.value.actor;
  let page: CommunityPage | null;
  try {
    const query = new URLSearchParams({ limit: String(LIST_LIMIT) });
    if (typeof cursor === 'string') query.set('cursor', cursor);
    page = checkedCommunityPage(
      await api<unknown>(`/api/v1/communities/mine?${query}`, read),
      actor,
      cursor,
    );
    if (!page) return { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 400 && error.code === 'INVALID_CURSOR') return { status: 'invalid' };
    }
    return { status: 'unavailable' };
  }
  const list = page.items;
  const moderated = list.filter((c) => c.viewerRole === 'OWNER' || c.viewerRole === 'MODERATOR');
  const rows: ManagedCommunityRow[] = [];
  // Existing per-community endpoints own the authorization. Bound fan-out and retain only
  // visible counts from checked responses, never applicant messages, post bodies, or raw totals.
  const concurrency = 4;
  for (let i = 0; i < moderated.length; i += concurrency) {
    rows.push(
      ...(await Promise.all(
        moderated.slice(i, i + concurrency).map(async (community) => {
          const id = encodeURIComponent(community.id);
          const [requests, pending] = await Promise.all([
            queue(`/api/v1/communities/${id}/join-requests?limit=${QUEUE_LIMIT}`, (raw) => {
              const page = checkedJoinQueue(raw, community.id);
              return page ? { visible: page.items.length, more: page.nextCursor !== null } : null;
            }),
            queue(`/api/v1/posts/community/${id}/pending?limit=${QUEUE_LIMIT}`, (raw) => {
              const page = checkedHeldQueue(raw, community.id, actor);
              return page ? { visible: page.length, more: page.length === QUEUE_LIMIT } : null;
            }),
          ]);
          return { community, requests, pending };
        }),
      )),
    );
  }
  return {
    status: 'ready',
    rows,
    memberOnly: list.length - moderated.length,
    listed: list.length,
    memberSum: memberSum(moderated),
    nextCursor: page.nextCursor,
  };
}
