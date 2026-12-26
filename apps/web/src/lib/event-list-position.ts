import type { EventView, Page } from './types';
export type EventPanel = 'discover' | 'mine' | 'invite';
export type EventCursorPosition = { valid: true; value?: string } | { valid: false };
export type EventPositions = Record<EventPanel, EventCursorPosition>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const names = { discover: 'cursor', mine: 'mineCursor', invite: 'inviteCursor' } as const;
const anchors = {
  discover: 'discover-heading',
  mine: 'mine-heading',
  invite: 'invited-heading',
} as const;
export function isEventViewerId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function cursor(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value);
}
export function eventCursorPosition(value: unknown): EventCursorPosition {
  if (value === undefined) return { valid: true };
  return cursor(value) ? { valid: true, value } : { valid: false };
}
export function eventPositions(params: {
  cursor?: unknown;
  mineCursor?: unknown;
  inviteCursor?: unknown;
}): EventPositions {
  return {
    discover: eventCursorPosition(params.cursor),
    mine: eventCursorPosition(params.mineCursor),
    invite: eventCursorPosition(params.inviteCursor),
  };
}
export function eventPanelHref(
  positions: EventPositions,
  panel: EventPanel,
  next?: string,
): string {
  const query = new URLSearchParams();
  for (const key of ['discover', 'mine', 'invite'] as const) {
    const current = positions[key];
    const value = key === panel ? next : current.valid ? current.value : undefined;
    if (cursor(value)) query.set(names[key], value);
  }
  return `/events${query.size ? `?${query}` : ''}#${anchors[panel]}`;
}
/** Reject an unexpected current own context before exposing any row. Ordering and the
 * visible-boundary continuation are solely the native server's, not inferred from filtered rows. */
export function exactEventPage(
  value: unknown,
  panel: EventPanel,
  viewerId: string | undefined,
  currentCursor?: string,
  limit = 20,
): Page<EventView> | null {
  const result = value as Page<EventView> | undefined;
  if (
    !Array.isArray(result?.items) ||
    result.items.length > limit ||
    result.totalCount !== null ||
    (result.nextCursor !== null && !cursor(result.nextCursor)) ||
    (currentCursor !== undefined && result.nextCursor === currentCursor)
  )
    return null;
  if (panel !== 'discover' && (!viewerId || !UUID.test(viewerId))) return null;
  const ids = new Set<string>();
  for (const event of result.items) {
    if (
      typeof event?.id !== 'string' ||
      !UUID.test(event.id) ||
      ids.has(event.id) ||
      typeof event.title !== 'string' ||
      !event.title.trim()
    )
      return null;
    if (
      panel === 'mine' &&
      event.hostId !== viewerId &&
      event.viewerRsvp !== 'GOING' &&
      event.viewerRsvp !== 'INTERESTED'
    )
      return null;
    if (panel === 'invite' && event.viewerInvited !== true) return null;
    ids.add(event.id);
  }
  return { items: result.items, nextCursor: result.nextCursor, totalCount: null };
}
