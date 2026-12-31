import type { EventView, Page } from './types';
export type EventPanel = 'discover' | 'mine' | 'invite';
export type EventCursorPosition = { valid: true; value?: string } | { valid: false };
export type EventPositions = Record<EventPanel, EventCursorPosition>;
export type EventDateRange =
  | { kind: 'absent' }
  | { kind: 'invalid'; from?: string; through?: string }
  | { kind: 'valid'; from: string; through: string };

function calendarDate(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith('0000')
  )
    return false;
  const time = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value;
}

export function eventDateRange(from: unknown, through: unknown): EventDateRange {
  if (from === undefined && through === undefined) return { kind: 'absent' };
  if (!calendarDate(from) || !calendarDate(through) || from > through)
    return {
      kind: 'invalid',
      from: calendarDate(from) ? from : undefined,
      through: calendarDate(through) ? through : undefined,
    };
  return { kind: 'valid', from, through };
}

function opaqueDateCursor(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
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
export function eventPositions(
  params: {
    cursor?: unknown;
    mineCursor?: unknown;
    inviteCursor?: unknown;
  },
  dates: EventDateRange = { kind: 'absent' },
): EventPositions {
  return {
    discover:
      dates.kind === 'valid'
        ? params.cursor === undefined
          ? { valid: true }
          : opaqueDateCursor(params.cursor)
            ? { valid: true, value: params.cursor }
            : { valid: false }
        : dates.kind === 'invalid'
          ? { valid: false }
          : eventCursorPosition(params.cursor),
    mine: eventCursorPosition(params.mineCursor),
    invite: eventCursorPosition(params.inviteCursor),
  };
}
export function eventPanelHref(
  positions: EventPositions,
  panel: EventPanel,
  next?: string,
  dates: EventDateRange = { kind: 'absent' },
): string {
  const query = new URLSearchParams();
  for (const key of ['discover', 'mine', 'invite'] as const) {
    const current = positions[key];
    const value = key === panel ? next : current.valid ? current.value : undefined;
    if (key === 'discover' && dates.kind === 'valid') {
      if (opaqueDateCursor(value)) query.set(names[key], value);
    } else if (cursor(value)) query.set(names[key], value);
  }
  if (dates.kind !== 'absent') {
    query.set('from', dates.from ?? '');
    query.set('through', dates.through ?? '');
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
  dates: EventDateRange = { kind: 'absent' },
): Page<EventView> | null {
  const result = value as Page<EventView> | undefined;
  if (
    !Array.isArray(result?.items) ||
    result.items.length > limit ||
    result.totalCount !== null ||
    (result.nextCursor !== null &&
      !(dates.kind === 'valid'
        ? opaqueDateCursor(result.nextCursor)
        : cursor(result.nextCursor))) ||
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
    if (panel === 'discover' && dates.kind === 'valid') {
      if (typeof event.startsAt !== 'string') return null;
      const start = new Date(event.startsAt);
      if (
        event.visibility !== 'PUBLIC' ||
        event.state !== 'SCHEDULED' ||
        !Number.isFinite(start.getTime())
      )
        return null;
      const day = start.toISOString().slice(0, 10);
      if (day < dates.from || day > dates.through) return null;
    }
    ids.add(event.id);
  }
  return { items: result.items, nextCursor: result.nextCursor, totalCount: null };
}
