import { isUuid } from '../../../content/post-receipt';
import { instantKey } from '../../../content/scheduled/scheduled-receipt';
import { VISIBILITIES } from '../../event-receipt';

export type EventText = { title: string; description: string };
export type EventSnapshot = EventText & {
  id: string;
  owner: string;
  visibility: (typeof VISIBILITIES)[number];
  startsAt: string;
  endsAt: string | null;
  timezone: string | null;
  locationName: string;
  coverMediaId: string | null;
  createdAt: string;
};

function trim(value: string) {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}
function optionalText(value: unknown, limit: number) {
  return value == null ? '' : typeof value === 'string' && value.length <= limit ? value : null;
}
/** Only standalone scheduled own offline events with manual place names. No online link or coordinates leave this parser. */
export function checkedEvent(raw: unknown, id: string, owner: string): EventSnapshot | null {
  if (!isUuid(id) || !isUuid(owner) || !raw || typeof raw !== 'object' || Array.isArray(raw))
    return null;
  const e = raw as Record<string, unknown>;
  const visibility = VISIBILITIES.find((v) => v === e.visibility);
  const startsAt = instantKey(e.startsAt),
    endsAt = instantKey(e.endsAt),
    createdAt = instantKey(e.createdAt);
  const description = optionalText(e.description, 5000),
    locationName = optionalText(e.locationName, 200);
  if (
    e.id !== id ||
    e.hostId !== owner ||
    e.canManage !== true ||
    e.communityId != null ||
    e.pageId != null ||
    e.state !== 'SCHEDULED' ||
    e.cancelReason != null ||
    e.online !== false ||
    e.onlineUrl != null ||
    e.locationLat != null ||
    e.locationLon != null ||
    !visibility ||
    !startsAt ||
    !createdAt ||
    (e.endsAt != null && (!endsAt || endsAt <= startsAt)) ||
    typeof e.title !== 'string' ||
    e.title.length > 160 ||
    !trim(e.title) ||
    description === null ||
    locationName === null ||
    (e.timezone != null && (typeof e.timezone !== 'string' || e.timezone.length > 64)) ||
    (e.coverMediaId != null && !isUuid(e.coverMediaId))
  )
    return null;
  return {
    id,
    owner,
    title: e.title,
    description,
    visibility,
    startsAt,
    endsAt,
    timezone: typeof e.timezone === 'string' ? e.timezone : null,
    locationName,
    coverMediaId: typeof e.coverMediaId === 'string' ? e.coverMediaId : null,
    createdAt,
  };
}
export function textPatch(base: EventSnapshot, draft: EventText): Partial<EventText> | null {
  if (
    !draft ||
    typeof draft.title !== 'string' ||
    draft.title.length > 160 ||
    !trim(draft.title) ||
    typeof draft.description !== 'string' ||
    draft.description.length > 5000
  )
    return null;
  const patch: Partial<EventText> = {};
  if (draft.title !== base.title && trim(draft.title) !== base.title)
    patch.title = trim(draft.title);
  if (draft.description !== base.description && trim(draft.description) !== base.description)
    patch.description = trim(draft.description);
  return patch;
}
export function sameEvent(a: EventSnapshot, b: EventSnapshot) {
  return (
    a.id === b.id &&
    a.owner === b.owner &&
    a.title === b.title &&
    a.description === b.description &&
    a.visibility === b.visibility &&
    a.startsAt === b.startsAt &&
    a.endsAt === b.endsAt &&
    a.timezone === b.timezone &&
    a.locationName === b.locationName &&
    a.coverMediaId === b.coverMediaId &&
    a.createdAt === b.createdAt
  );
}
