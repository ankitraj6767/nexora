import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid } from '../../../content/post-receipt';
import { instantKey } from '../../../content/scheduled/scheduled-receipt';
import { readOwnScope } from '../../../pages/managed-pages-read';
import { checkedCommunity } from '../community-read';
import { communityDisplayName, isNativeCommunityName } from '../presentation-receipt';
import { checkedRules, validRuleScope, type RuleRow, type RuleScope } from './rule-receipt';
export { checkedRules } from './rule-receipt';

const LIMIT = 20;
const read = { expectedStatus: 200, cache: 'no-store' } as const;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
export interface AnnouncementRow {
  id: string;
  body: string;
  createdAt: string;
  pinnedUntil: string | null;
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
      manager: RuleScope;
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
  const role = confirmed.community.viewerRole;
  if (
    (role !== 'OWNER' && role !== 'MODERATOR') ||
    role !== initial.community.viewerRole ||
    confirmed.community.slug !== initial.community.slug
  )
    return { status: 'unavailable' };
  return {
    status: 'ready',
    communityId: confirmed.community.id,
    name: communityDisplayName(confirmed.community.name, confirmed.community.slug),
    manager: { actor, communityId: confirmed.community.id, role, slug: confirmed.community.slug },
    rules,
    announcements,
  };
}

/** A rule-only fresh read for the existing current management action. No announcement fanout. */
export async function readRuleSnapshot(scope: RuleScope): Promise<Read<RuleRow[]>> {
  if (!validRuleScope(scope)) return { status: 'unavailable' };
  const own = await readOwnScope();
  if (own.status !== 'ready') return { status: own.status };
  if (own.value.actor !== scope.actor) return { status: 'unavailable' };
  const path = `/api/v1/communities/${encodeURIComponent(scope.communityId)}`;
  const current = await header(path, scope.communityId, scope.actor);
  if (current.status === 'denied') return { status: 'denied' };
  if (
    current.status !== 'ready' ||
    current.community.viewerRole !== scope.role ||
    current.community.slug !== scope.slug
  )
    return { status: 'unavailable' };
  const rules = await section(path + '/rules', checkedRules);
  const finalActor = await readOwnScope();
  if (finalActor.status !== 'ready') return { status: finalActor.status };
  if (finalActor.value.actor !== scope.actor) return { status: 'unavailable' };
  const finalHeader = await header(path, scope.communityId, scope.actor);
  if (finalHeader.status === 'denied') return { status: 'denied' };
  if (
    finalHeader.status !== 'ready' ||
    finalHeader.community.viewerRole !== scope.role ||
    finalHeader.community.slug !== scope.slug
  )
    return { status: 'unavailable' };
  return rules;
}
