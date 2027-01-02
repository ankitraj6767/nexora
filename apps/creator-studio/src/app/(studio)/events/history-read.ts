import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import { instantKey } from '../content/scheduled/scheduled-receipt';
import { checkedEvent } from './[eventId]/edit/receipt';
export const EVENT_LIMIT = 20;
const CURSOR = /^[A-Za-z0-9_-]{1,2048}$/;
const VISIBILITIES = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
  'COMMUNITY',
] as const;
type Visibility = (typeof VISIBILITIES)[number];
type State = 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';
export function validCursor(raw: unknown): raw is string {
  return typeof raw === 'string' && CURSOR.exec(raw)?.[0] === raw;
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function visibility(raw: unknown): raw is Visibility {
  return VISIBILITIES.some((v) => v === raw);
}
function state(raw: unknown): raw is State {
  return raw === 'SCHEDULED' || raw === 'COMPLETED' || raw === 'CANCELLED';
}
function nativeTitle(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length <= 160 &&
    [...raw].some((c) => (c.codePointAt(0) ?? 0) > 32)
  );
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 2147483647;
}
export interface HostedEvent {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  state: State;
  visibility: Visibility;
  goingCount: number;
  interestedCount: number;
  canEditText: boolean;
}
export interface HostedPage {
  items: HostedEvent[];
  nextCursor: string | null;
  filtered: number;
}
/** Native mine includes RSVP rows. Validate current association and order; project only standalone events hosted by this actor. */
export function checkedHostedPage(raw: unknown, owner: string, cursor?: string): HostedPage | null {
  const p = object(raw);
  if (
    !isUuid(owner) ||
    !p ||
    !Array.isArray(p.items) ||
    p.items.length > EVENT_LIMIT ||
    p.totalCount !== null ||
    (p.empty !== undefined && p.empty !== (p.items.length === 0)) ||
    (p.nextCursor !== null &&
      (!validCursor(p.nextCursor) || p.nextCursor === cursor || p.items.length === 0))
  )
    return null;
  const items: HostedEvent[] = [],
    seen = new Set<string>();
  let previous: string | null = null,
    filtered = 0;
  for (const value of p.items as unknown[]) {
    const e = object(value),
      start = instantKey(e?.startsAt),
      end = instantKey(e?.endsAt);
    if (
      !e ||
      !isUuid(e.id) ||
      seen.has(e.id.toLowerCase()) ||
      !isUuid(e.hostId) ||
      (e.hostId !== owner && e.viewerRsvp !== 'GOING' && e.viewerRsvp !== 'INTERESTED') ||
      !start ||
      typeof e.startsAt !== 'string' ||
      (e.endsAt != null && (typeof e.endsAt !== 'string' || !end || end <= start)) ||
      (e.communityId != null && !isUuid(e.communityId)) ||
      (e.pageId != null && !isUuid(e.pageId))
    )
      return null;
    const order = start + e.id.toLowerCase();
    if (previous !== null && order >= previous) return null;
    previous = order;
    seen.add(e.id.toLowerCase());
    if (e.hostId !== owner || e.communityId != null || e.pageId != null) {
      filtered++;
      continue;
    }
    if (
      !nativeTitle(e.title) ||
      !state(e.state) ||
      !visibility(e.visibility) ||
      e.visibility === 'COMMUNITY' ||
      e.canManage !== true ||
      !count(e.goingCount) ||
      !count(e.interestedCount)
    )
      return null;
    items.push({
      id: e.id,
      title: e.title,
      startsAt: e.startsAt,
      endsAt: typeof e.endsAt === 'string' ? e.endsAt : null,
      state: e.state,
      visibility: e.visibility,
      goingCount: e.goingCount,
      interestedCount: e.interestedCount,
      canEditText: checkedEvent(e, e.id, owner) !== null,
    });
  }
  return { items, nextCursor: p.nextCursor, filtered };
}
export type HostedRead =
  | { status: 'ready'; owner: string; page: HostedPage }
  | { status: 'invalid' | 'denied' | 'unavailable' };
const READ = { expectedStatus: 200, cache: 'no-store' as const };
export async function readHostedEvents(cursor: unknown): Promise<HostedRead> {
  if (cursor !== undefined && !validCursor(cursor)) return { status: 'invalid' };
  try {
    const owner = ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
    if (!owner) return { status: 'unavailable' };
    const query = new URLSearchParams({ limit: String(EVENT_LIMIT) });
    if (typeof cursor === 'string') query.set('cursor', cursor);
    const page = checkedHostedPage(
      await api<unknown>('/api/v1/events/mine?' + query.toString(), READ),
      owner,
      typeof cursor === 'string' ? cursor : undefined,
    );
    if (!page) return { status: 'unavailable' };
    if (ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) !== owner)
      return { status: 'unavailable' };
    return { status: 'ready', owner, page };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 400 && error.code === 'INVALID_CURSOR' && typeof cursor === 'string')
        return { status: 'invalid' };
    }
    return { status: 'unavailable' };
  }
}
