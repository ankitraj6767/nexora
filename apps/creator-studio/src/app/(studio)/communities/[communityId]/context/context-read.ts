import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid } from '../../../content/post-receipt';
import { instantKey } from '../../../content/scheduled/scheduled-receipt';
import { readOwnScope } from '../../../pages/managed-pages-read';
import { checkedCommunity } from '../community-read';
import { communityDisplayName, isNativeCommunityName } from '../presentation-receipt';

const LIMIT = 20;
const read = { expectedStatus: 200, cache: 'no-store' } as const;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
export interface RuleRow {
  id: string;
  number: number;
  title: string;
  description: string;
}
export interface AnnouncementRow {
  id: string;
  body: string;
  createdAt: string;
  pinnedUntil: string | null;
}
export function checkedRules(raw: unknown): RuleRow[] | null {
  if (!Array.isArray(raw) || raw.length > LIMIT) return null;
  const result: RuleRow[] = [];
  const ids = new Set<string>();
  let previous = -1;
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.id) ||
      ids.has(row.id.toLowerCase()) ||
      typeof row.sortOrder !== 'number' ||
      !Number.isInteger(row.sortOrder) ||
      row.sortOrder < 0 ||
      row.sortOrder > 32767 ||
      row.sortOrder < previous ||
      !isNativeCommunityName(row.title) ||
      row.title.length > 160 ||
      (row.description != null &&
        (typeof row.description !== 'string' || row.description.length > 1000))
    )
      return null;
    ids.add(row.id.toLowerCase());
    previous = row.sortOrder;
    // Native legacy order can include gaps or ties; never renumber or resort them.
    result.push({
      id: row.id,
      number: row.sortOrder,
      title: row.title,
      description: row.description ?? '',
    });
  }
  return result;
}
export function checkedAnnouncements(raw: unknown, communityId: string): AnnouncementRow[] | null {
  if (!isUuid(communityId) || !Array.isArray(raw) || raw.length > LIMIT) return null;
  const result: AnnouncementRow[] = [];
  const ids = new Set<string>();
  let previousTime: string | null = null,
    previousId: string | null = null;
  for (const value of raw as unknown[]) {
    const row = object(value),
      time = instantKey(row?.createdAt);
    if (
      !row ||
      !isUuid(row.id) ||
      ids.has(row.id.toLowerCase()) ||
      !isUuid(row.communityId) ||
      row.communityId.toLowerCase() !== communityId.toLowerCase() ||
      typeof row.createdAt !== 'string' ||
      time === null ||
      !isNativeCommunityName(row.body) ||
      row.body.length > 2000 ||
      (row.pinnedUntil != null &&
        (typeof row.pinnedUntil !== 'string' || instantKey(row.pinnedUntil) === null)) ||
      (previousTime !== null &&
        (time > previousTime ||
          (time === previousTime && previousId !== null && row.id.toLowerCase() >= previousId)))
    )
      return null;
    const id = row.id.toLowerCase();
    ids.add(id);
    previousTime = time;
    previousId = id;
    // No author IDs, profile reads or linked-post hydration: the text is the useful context here.
    result.push({
      id: row.id,
      body: row.body,
      createdAt: row.createdAt,
      pinnedUntil: typeof row.pinnedUntil === 'string' ? row.pinnedUntil : null,
    });
  }
  return result;
}
type Read<T> = { status: 'ready'; value: T } | { status: 'denied' } | { status: 'unavailable' };
type Management = NonNullable<ReturnType<typeof checkedCommunity>>;
type Header =
  | { status: 'ready'; community: Management }
  | { status: 'missing' | 'denied' | 'unavailable' };
export type ContextRead =
  | {
      status: 'ready';
      communityId: string;
      name: string;
      rules: Read<RuleRow[]>;
      announcements: Read<AnnouncementRow[]>;
    }
  | { status: 'missing' | 'denied' | 'unavailable' };
async function section<T>(path: string, check: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const result = check(await api<unknown>(path, read));
    return result === null ? { status: 'unavailable' } : { status: 'ready', value: result };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
async function header(path: string, id: string, actor: string): Promise<Header> {
  try {
    const result = checkedCommunity(await api<unknown>(path, read), id, actor);
    if (!result) return { status: 'unavailable' };
    if (result.viewerRole !== 'OWNER' && result.viewerRole !== 'MODERATOR')
      return { status: 'denied' };
    return { status: 'ready', community: result };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 404 || error.status === 400) return { status: 'missing' };
    }
    return { status: 'unavailable' };
  }
}
/** A deliberate management read, not a broader reader or moderation permission. */
export async function readContext(communityId: unknown): Promise<ContextRead> {
  if (!isUuid(communityId)) return { status: 'missing' };
  const own = await readOwnScope();
  if (own.status !== 'ready') return { status: own.status };
  const actor = own.value.actor,
    path = `/api/v1/communities/${encodeURIComponent(communityId)}`;
  const initial = await header(path, communityId, actor);
  if (initial.status !== 'ready') return { status: initial.status };
  const [rules, announcements] = await Promise.all([
    section(path + '/rules', checkedRules),
    section(path + '/announcements?limit=' + LIMIT, (raw) =>
      checkedAnnouncements(raw, communityId),
    ),
  ]);
  // Retire the two bounded reads if the current management account or role changed.
  const confirmedOwner = await readOwnScope();
  if (confirmedOwner.status !== 'ready') return { status: confirmedOwner.status };
  if (confirmedOwner.value.actor !== actor) return { status: 'unavailable' };
  const confirmed = await header(path, communityId, actor);
  if (confirmed.status !== 'ready') return { status: confirmed.status };
  if (
    confirmed.community.viewerRole !== initial.community.viewerRole ||
    confirmed.community.slug !== initial.community.slug
  )
    return { status: 'unavailable' };
  return {
    status: 'ready',
    communityId: confirmed.community.id,
    name: communityDisplayName(confirmed.community.name, confirmed.community.slug),
    rules,
    announcements,
  };
}
