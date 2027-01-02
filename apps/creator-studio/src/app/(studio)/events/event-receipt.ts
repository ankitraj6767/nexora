import { isUuid } from '../content/post-receipt';
import { instantKey } from '../content/scheduled/scheduled-receipt';
import { isNativeCommunityName } from '../communities/[communityId]/presentation-receipt';

export const VISIBILITIES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'] as const;
type Visibility = (typeof VISIBILITIES)[number];
export type EventDraft = {
  title: string;
  description: string;
  visibility: Visibility | '';
  startsAt: string;
  endsAt: string;
  locationName: string;
};
type EventBody = {
  title: string;
  description: string;
  visibility: Visibility;
  startsAt: string;
  endsAt: string | null;
  timezone: 'UTC';
  online: false;
  locationName: string;
};
export type CreatedEvent = {
  id: string;
  title: string;
  startsAt: string;
  state: 'SCHEDULED' | 'COMPLETED';
};
function trim(value: string): string {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}
export function utcMinute(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) || raw.length !== 16)
    return null;
  const instant = raw + ':00Z';
  return instantKey(instant) ? instant : null;
}
export function createBody(draft: EventDraft): EventBody | null {
  if (
    !draft ||
    !isNativeCommunityName(draft.title) ||
    draft.title.length > 160 ||
    typeof draft.description !== 'string' ||
    draft.description.length > 5000 ||
    typeof draft.locationName !== 'string' ||
    draft.locationName.length > 200 ||
    !VISIBILITIES.some((v) => v === draft.visibility) ||
    !draft.visibility ||
    typeof draft.endsAt !== 'string'
  )
    return null;
  const startsAt = utcMinute(draft.startsAt),
    endsAt = draft.endsAt === '' ? null : utcMinute(draft.endsAt);
  if (!startsAt || (draft.endsAt !== '' && !endsAt) || (endsAt !== null && endsAt <= startsAt))
    return null;
  return {
    title: trim(draft.title),
    description: trim(draft.description),
    visibility: draft.visibility,
    startsAt,
    endsAt,
    timezone: 'UTC',
    online: false,
    locationName: trim(draft.locationName),
  };
}
export function createdEvent(raw: unknown, owner: string, body: EventBody): CreatedEvent | null {
  const e =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (
    !e ||
    !isUuid(e.id) ||
    e.hostId !== owner ||
    e.title !== body.title ||
    (e.description ?? '') !== body.description ||
    e.visibility !== body.visibility ||
    instantKey(e.startsAt) !== instantKey(body.startsAt) ||
    (body.endsAt === null ? e.endsAt != null : instantKey(e.endsAt) !== instantKey(body.endsAt)) ||
    e.timezone !== 'UTC' ||
    e.online !== false ||
    e.onlineUrl != null ||
    e.communityId != null ||
    e.pageId != null ||
    e.coverMediaId != null ||
    (e.locationName ?? '') !== body.locationName ||
    e.locationLat != null ||
    e.locationLon != null ||
    (e.state !== 'SCHEDULED' && e.state !== 'COMPLETED') ||
    e.cancelReason != null ||
    e.viewerRsvp !== 'GOING' ||
    e.viewerInvited !== false ||
    e.canManage !== true ||
    e.goingCount !== 1 ||
    e.interestedCount !== 0 ||
    !Array.isArray(e.cohostIds) ||
    e.cohostIds.length !== 0 ||
    !instantKey(e.createdAt)
  )
    return null;
  return { id: e.id, title: body.title, startsAt: body.startsAt, state: e.state };
}
