import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { readOwnScope } from '../../../pages/managed-pages-read';
import { isUuid } from '../../../content/post-receipt';
import { instantKey } from '../../../content/scheduled/scheduled-receipt';
import { checkedCommunity } from '../community-read';
import { communityDisplayName } from '../presentation-receipt';

export const EVENT_LIMIT = 50;
const VISIBILITIES = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'COMMUNITY',
  'PRIVATE',
] as const;
type Visibility = (typeof VISIBILITIES)[number];
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 2147483647;
}
function visibility(raw: unknown): raw is Visibility {
  return VISIBILITIES.some((v) => v === raw);
}
// Native event updates use Java String.trim() + isEmpty, not String.isBlank.
function nativeTitle(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length <= 160 &&
    [...raw].some((character) => (character.codePointAt(0) ?? 0) > 32)
  );
}
export interface VisibleEvent {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  visibility: Visibility;
  goingCount: number;
  interestedCount: number;
}
/** Whitelist only the metadata shown. No join URLs, locations, hosts, cohosts, or attendee hydration. */
export function checkedEvents(raw: unknown, communityId: string): VisibleEvent[] | null {
  if (!isUuid(communityId) || !Array.isArray(raw) || raw.length > EVENT_LIMIT) return null;
  const events: VisibleEvent[] = [];
  const ids = new Set<string>();
  let previousTime: string | null = null,
    previousId: string | null = null;
  for (const value of raw as unknown[]) {
    const row = object(value),
      start = instantKey(row?.startsAt),
      end = instantKey(row?.endsAt);
    if (
      !row ||
      !isUuid(row.id) ||
      ids.has(row.id.toLowerCase()) ||
      !isUuid(row.communityId) ||
      row.communityId.toLowerCase() !== communityId.toLowerCase() ||
      !nativeTitle(row.title) ||
      row.state !== 'SCHEDULED' ||
      !visibility(row.visibility) ||
      typeof row.startsAt !== 'string' ||
      !start ||
      (row.endsAt != null && (typeof row.endsAt !== 'string' || !end || end <= start)) ||
      !count(row.goingCount) ||
      !count(row.interestedCount) ||
      (previousTime !== null &&
        (start < previousTime ||
          (start === previousTime && previousId !== null && row.id.toLowerCase() <= previousId)))
    )
      return null;
    const id = row.id.toLowerCase();
    ids.add(id);
    previousTime = start;
    previousId = id;
    events.push({
      id: row.id,
      title: row.title,
      startsAt: row.startsAt,
      endsAt: typeof row.endsAt === 'string' ? row.endsAt : null,
      visibility: row.visibility,
      goingCount: row.goingCount,
      interestedCount: row.interestedCount,
    });
  }
  return events;
}
type Failure = { status: 'missing' | 'denied' | 'unavailable' };
type Header =
  | { status: 'ready'; value: NonNullable<ReturnType<typeof checkedCommunity>> }
  | Failure;
export type CommunityEventsRead =
  | { status: 'ready'; communityId: string; name: string; events: VisibleEvent[] }
  | Failure;
const read = { expectedStatus: 200, cache: 'no-store' as const };
async function failure(error: unknown): Promise<Failure> {
  if (error instanceof ApiError) {
    if (error.isUnauthenticated) await redirectUnauthenticated();
    if (error.isForbidden) return { status: 'denied' };
    if (error.status === 404) return { status: 'missing' };
  }
  return { status: 'unavailable' };
}
async function header(path: string, id: string, actor: string): Promise<Header> {
  try {
    const raw = object(await api<unknown>(path, read));
    const current = checkedCommunity(raw, id, actor);
    if (!current) return { status: 'unavailable' };
    if (
      raw?.canRead !== true ||
      (current.viewerRole !== 'OWNER' && current.viewerRole !== 'MODERATOR')
    )
      return { status: 'denied' };
    return { status: 'ready', value: current };
  } catch (error) {
    return failure(error);
  }
}
export async function readCommunityEvents(communityId: unknown): Promise<CommunityEventsRead> {
  if (!isUuid(communityId)) return { status: 'missing' };
  const own = await readOwnScope();
  if (own.status !== 'ready') return { status: own.status };
  const actor = own.value.actor,
    path = `/api/v1/communities/${encodeURIComponent(communityId)}`;
  const initial = await header(path, communityId, actor);
  if (initial.status !== 'ready') return initial;
  let events: VisibleEvent[] | null;
  try {
    events = checkedEvents(await api<unknown>(path + '/events', read), communityId);
  } catch (error) {
    return failure(error);
  }
  if (events === null) return { status: 'unavailable' };
  const confirmedActor = await readOwnScope();
  if (confirmedActor.status !== 'ready') return { status: confirmedActor.status };
  if (confirmedActor.value.actor !== actor) return { status: 'unavailable' };
  const confirmed = await header(path, communityId, actor);
  if (confirmed.status !== 'ready') return confirmed;
  if (
    confirmed.value.viewerRole !== initial.value.viewerRole ||
    confirmed.value.slug !== initial.value.slug ||
    confirmed.value.visibility !== initial.value.visibility
  )
    return { status: 'unavailable' };
  return {
    status: 'ready',
    communityId: confirmed.value.id,
    name: communityDisplayName(confirmed.value.name, confirmed.value.slug),
    events,
  };
}
