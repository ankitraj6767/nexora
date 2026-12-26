import type { EventView, EventVisibility } from './types';
import { isoInstant } from './event-create-receipt';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const VISIBILITIES = new Set<EventVisibility>([
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'COMMUNITY',
  'PRIVATE',
]);
export type EventEditBase = {
  title: string;
  description: string | null;
  visibility: EventVisibility;
  communityId: string | null;
  startsAt: string;
  endsAt: string | null;
  timezone: string;
  online: boolean;
  onlineUrl: string | null;
  locationName: string | null;
  locationLat: number | null;
  locationLon: number | null;
};
export type EventEditScope = {
  eventId: string;
  expectedViewerId: string;
  expectedHostId: string;
  base: EventEditBase;
};
export type EventEditPatch = {
  title?: string;
  description?: string;
  visibility?: EventVisibility;
  startsAt?: string;
  endsAt?: string;
  timezone?: string;
  relocate?: boolean;
  online?: boolean;
  onlineUrl?: string;
  locationName?: string;
  locationLat?: number;
  locationLon?: number;
};
export function eventEditBase(event: EventView): EventEditBase {
  return {
    title: event.title,
    description: event.description ?? null,
    visibility: event.visibility,
    communityId: event.communityId ?? null,
    startsAt: isoInstant(event.startsAt) ?? event.startsAt,
    endsAt: event.endsAt == null ? null : (isoInstant(event.endsAt) ?? event.endsAt),
    timezone: event.timezone,
    online: event.online,
    onlineUrl: event.onlineUrl ?? null,
    locationName: event.locationName ?? null,
    locationLat: event.locationLat ?? null,
    locationLon: event.locationLon ?? null,
  };
}
export function sameEventEditBase(a: EventEditBase, b: EventEditBase): boolean {
  return (
    Object.keys(a).every(
      (key) => a[key as keyof EventEditBase] === b[key as keyof EventEditBase],
    ) && Object.keys(a).length === Object.keys(b).length
  );
}
export function currentEventManager(
  event: EventView | undefined,
  scope: EventEditScope,
): event is EventView {
  return (
    !!event &&
    event.id === scope.eventId &&
    event.hostId === scope.expectedHostId &&
    event.canManage === true &&
    event.state === 'SCHEDULED' &&
    sameEventEditBase(eventEditBase(event), scope.base)
  );
}
function optionalText(value: unknown, max: number): value is string | undefined {
  return (
    value === undefined || (typeof value === 'string' && Array.from(value.trim()).length <= max)
  );
}
export function eventEditBody(
  scope: EventEditScope,
  changes: EventEditPatch,
): EventEditPatch | null {
  if (
    !scope?.base ||
    ![scope.eventId, scope.expectedViewerId, scope.expectedHostId].every(
      (v) => typeof v === 'string' && UUID.test(v),
    ) ||
    !changes ||
    !Object.keys(changes).length ||
    Object.keys(changes).some(
      (key) =>
        ![
          'title',
          'description',
          'visibility',
          'startsAt',
          'endsAt',
          'timezone',
          'relocate',
          'online',
          'onlineUrl',
          'locationName',
          'locationLat',
          'locationLon',
        ].includes(key),
    )
  )
    return null;
  if (
    !optionalText(changes.title, 160) ||
    changes.title?.trim() === '' ||
    !optionalText(changes.description, 5000) ||
    !optionalText(changes.onlineUrl, 500) ||
    !optionalText(changes.locationName, 200) ||
    (changes.visibility !== undefined &&
      (!VISIBILITIES.has(changes.visibility) ||
        (scope.base.visibility === 'COMMUNITY' && changes.visibility !== 'COMMUNITY') ||
        (changes.visibility === 'COMMUNITY' && scope.base.communityId == null)))
  )
    return null;
  if (changes.startsAt !== undefined) {
    if (
      !isoInstant(changes.startsAt) ||
      (changes.endsAt !== undefined &&
        (!isoInstant(changes.endsAt) || Date.parse(changes.endsAt) <= Date.parse(changes.startsAt)))
    )
      return null;
    if (changes.timezone !== undefined) {
      if (typeof changes.timezone !== 'string' || !changes.timezone.trim()) return null;
      try {
        new Intl.DateTimeFormat('en', { timeZone: changes.timezone });
      } catch {
        return null;
      }
    }
  } else if (changes.endsAt !== undefined || changes.timezone !== undefined) return null;
  if (changes.relocate === true) {
    if (
      typeof changes.online !== 'boolean' ||
      (changes.online && !changes.onlineUrl?.trim()) ||
      (!changes.online && changes.onlineUrl !== undefined)
    )
      return null;
    const venue = changes.locationName?.trim();
    const sameVenue =
      (venue === undefined || venue === '' ? null : venue) === scope.base.locationName;
    // This UI has no map picker. Preserve the already authorized, rounded coordinates only when
    // the existing venue name stays the same; a new explicit venue clears old coordinates.
    if (sameVenue) {
      if (
        (changes.locationLat ?? null) !== scope.base.locationLat ||
        (changes.locationLon ?? null) !== scope.base.locationLon
      )
        return null;
    } else if (changes.locationLat !== undefined || changes.locationLon !== undefined) return null;
  } else if (
    changes.relocate !== undefined ||
    [
      changes.online,
      changes.onlineUrl,
      changes.locationName,
      changes.locationLat,
      changes.locationLon,
    ].some((v) => v !== undefined)
  )
    return null;
  const patch: EventEditPatch = {
    ...(changes.title !== undefined ? { title: changes.title.trim() } : {}),
    ...(changes.description !== undefined ? { description: changes.description.trim() } : {}),
    ...(changes.visibility !== undefined ? { visibility: changes.visibility } : {}),
    ...(changes.startsAt !== undefined
      ? {
          startsAt: changes.startsAt,
          ...(changes.endsAt !== undefined ? { endsAt: changes.endsAt } : {}),
          ...(changes.timezone !== undefined ? { timezone: changes.timezone } : {}),
        }
      : {}),
    ...(changes.relocate === true
      ? {
          relocate: true,
          online: changes.online,
          ...(changes.online && changes.onlineUrl?.trim()
            ? { onlineUrl: changes.onlineUrl.trim() }
            : {}),
          ...(changes.locationName?.trim() ? { locationName: changes.locationName.trim() } : {}),
          ...(changes.locationLat !== undefined ? { locationLat: changes.locationLat } : {}),
          ...(changes.locationLon !== undefined ? { locationLon: changes.locationLon } : {}),
        }
      : {}),
  };
  return Object.keys(patch).length ? patch : null;
}
export function exactEventEditReceipt(
  event: EventView | undefined,
  scope: EventEditScope,
  patch: EventEditPatch,
): event is EventView {
  if (
    event?.id !== scope.eventId ||
    event.hostId !== scope.expectedHostId ||
    event.state !== 'SCHEDULED' ||
    event.canManage !== true ||
    (event.communityId ?? null) !== scope.base.communityId
  )
    return false;
  const expected: EventEditBase = {
    ...scope.base,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.description !== undefined ? { description: patch.description || null } : {}),
    ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
    ...(patch.startsAt !== undefined
      ? {
          startsAt: isoInstant(patch.startsAt) ?? patch.startsAt,
          endsAt: patch.endsAt === undefined ? null : (isoInstant(patch.endsAt) ?? patch.endsAt),
          timezone: patch.timezone ?? scope.base.timezone,
        }
      : {}),
    ...(patch.relocate === true
      ? {
          online: patch.online === true,
          onlineUrl: patch.onlineUrl ?? null,
          locationName: patch.locationName ?? null,
          locationLat: patch.locationLat ?? null,
          locationLon: patch.locationLon ?? null,
        }
      : {}),
  };
  // A different concurrently committed editable value is not an exact receipt. Review actual state
  // instead of retrying or claiming the entire new privacy/time/venue projection.
  return sameEventEditBase(eventEditBase(event), expected);
}
