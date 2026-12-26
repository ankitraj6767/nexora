import type { EventView, EventVisibility } from './types';

export type EventCreateDraft = {
  expectedViewerId: string;
  title: string;
  description?: string;
  visibility: EventVisibility;
  communityId?: string;
  startsAt: string;
  endsAt?: string;
  timezone: string;
  online: boolean;
  onlineUrl?: string;
  locationName?: string;
};
export type EventCreateBody = Omit<EventCreateDraft, 'expectedViewerId'>;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const VISIBILITIES = new Set<EventVisibility>([
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'COMMUNITY',
  'PRIVATE',
]);
export function isoInstant(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) return null;
  const epoch = Date.parse(match[1] + 'Z');
  if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0, 19) !== match[1])
    return null;
  return match[1] + '.' + (match[2] ?? '').padEnd(9, '0') + 'Z';
}
function optionalText(value: unknown, max: number) {
  return (
    value === undefined || (typeof value === 'string' && Array.from(value.trim()).length <= max)
  );
}
export function eventCreateBody(input: EventCreateDraft): EventCreateBody | null {
  if (
    !input ||
    typeof input.expectedViewerId !== 'string' ||
    !UUID.test(input.expectedViewerId) ||
    typeof input.title !== 'string' ||
    input.title.trim() === '' ||
    Array.from(input.title.trim()).length > 160 ||
    !VISIBILITIES.has(input.visibility) ||
    (input.visibility === 'COMMUNITY'
      ? typeof input.communityId !== 'string' || !UUID.test(input.communityId)
      : input.communityId !== undefined) ||
    !isoInstant(input.startsAt) ||
    (input.endsAt !== undefined &&
      (!isoInstant(input.endsAt) || Date.parse(input.endsAt) <= Date.parse(input.startsAt))) ||
    typeof input.timezone !== 'string' ||
    input.timezone.trim() === '' ||
    typeof input.online !== 'boolean' ||
    (input.online && (typeof input.onlineUrl !== 'string' || !input.onlineUrl.trim())) ||
    !optionalText(input.description, 5000) ||
    !optionalText(input.onlineUrl, 500) ||
    !optionalText(input.locationName, 200)
  )
    return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: input.timezone });
  } catch {
    return null;
  }
  return {
    title: input.title.trim(),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    visibility: input.visibility,
    ...(input.visibility === 'COMMUNITY' ? { communityId: input.communityId } : {}),
    startsAt: input.startsAt,
    ...(input.endsAt ? { endsAt: input.endsAt } : {}),
    timezone: input.timezone,
    online: input.online,
    ...(input.online && input.onlineUrl?.trim() ? { onlineUrl: input.onlineUrl.trim() } : {}),
    ...(input.locationName?.trim() ? { locationName: input.locationName.trim() } : {}),
  };
}
/** Exact current host receipt. Reject changed privacy, title, intended local instant and online URL;
 * nullable omitted fields are allowed only when the submitted value was absent. Never render the
 * returned private event URL itself as an acknowledgment; callers need only the confirmed ID. */
export function exactEventCreateReceipt(
  value: EventView | undefined,
  viewerId: string,
  body: EventCreateBody,
): value is EventView {
  return (
    !!value &&
    typeof value.id === 'string' &&
    UUID.test(value.id) &&
    value.hostId === viewerId &&
    value.canManage === true &&
    value.state === 'SCHEDULED' &&
    value.viewerRsvp === 'GOING' &&
    value.viewerInvited === false &&
    value.goingCount === 1 &&
    value.interestedCount === 0 &&
    Array.isArray(value.cohostIds) &&
    value.cohostIds.length === 0 &&
    value.pageId == null &&
    value.cancelReason == null &&
    value.title === body.title &&
    (value.description ?? undefined) === body.description &&
    value.visibility === body.visibility &&
    (value.communityId ?? undefined) === body.communityId &&
    isoInstant(value.startsAt) === isoInstant(body.startsAt) &&
    (body.endsAt === undefined
      ? value.endsAt == null
      : isoInstant(value.endsAt) === isoInstant(body.endsAt)) &&
    value.timezone === body.timezone &&
    value.online === body.online &&
    (value.onlineUrl ?? undefined) === body.onlineUrl &&
    (value.locationName ?? undefined) === body.locationName &&
    isoInstant(value.createdAt) !== null
  );
}
