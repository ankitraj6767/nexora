import type { EventView, RsvpStatus } from './types';

export function authorizedEventJoinUrl(event: EventView): string | null {
  if (
    event.online !== true ||
    event.state !== 'SCHEDULED' ||
    (event.canManage !== true && event.viewerRsvp !== 'GOING') ||
    typeof event.onlineUrl !== 'string' ||
    !event.onlineUrl.trim()
  )
    return null;
  try {
    const url = new URL(event.onlineUrl);
    return url.protocol === 'https:' || url.protocol === 'http:' ? event.onlineUrl : null;
  } catch {
    return null;
  }
}

/** A current authenticated RSVP receipt may carry a manager's link even after declining attendance. */
export function exactEventRsvpReceipt(
  event: EventView | null | undefined,
  eventId: string,
  status: RsvpStatus,
): event is EventView {
  if (
    event?.id !== eventId ||
    event.viewerRsvp !== status ||
    event.state !== 'SCHEDULED' ||
    typeof event.canManage !== 'boolean' ||
    typeof event.online !== 'boolean'
  )
    return false;
  return event.onlineUrl == null || authorizedEventJoinUrl(event) !== null;
}
