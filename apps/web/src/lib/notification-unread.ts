export const UNREAD_OWNER = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function unreadCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function nativeUnreadCount(receipt: unknown): number | null {
  return typeof receipt === 'object' && receipt !== null && 'unread' in receipt
    ? unreadCount(receipt.unread)
    : null;
}

export type BadgeState = {
  owner: string;
  serverCount: number | null;
  count: number | null;
  freshness: 'confirmed' | 'unavailable' | 'retired';
  revision: number;
};

export function initialBadge(owner: string, initial: unknown): BadgeState {
  const count = unreadCount(initial);
  const validOwner = UNREAD_OWNER.test(owner);
  return {
    owner,
    serverCount: count,
    count: validOwner ? count : null,
    freshness: !validOwner ? 'retired' : count === null ? 'unavailable' : 'confirmed',
    revision: 0,
  };
}

function nextBadge(state: BadgeState, count: number | null): BadgeState {
  if (state.freshness === 'retired') return state;
  return {
    ...state,
    count: count ?? state.count,
    freshness: count === null ? 'unavailable' : 'confirmed',
    revision: state.revision + 1,
  };
}

/** An unrelated shell rerender must not replace a newer realtime projection with the same old prop. */
export function serverBadge(state: BadgeState, initial: unknown): BadgeState {
  const count = unreadCount(initial);
  if (state.serverCount === count || state.freshness === 'retired') return state;
  return { ...nextBadge(state, count), serverCount: count };
}

export function realtimeBadge(
  state: BadgeState,
  event: { type: string; ch?: string; d?: Record<string, unknown> },
): BadgeState {
  if (event.type !== 'NOTIFICATION' || event.ch !== `user:${state.owner}`) return state;
  return nextBadge(state, unreadCount(event.d?.unreadCount));
}

export type BadgeRead =
  | { kind: 'confirmed'; owner: string; count: number }
  | { kind: 'unavailable' }
  | { kind: 'retired' };

export function badgeReadFromReceipt(receipt: unknown, expectedOwner: string): BadgeRead {
  if (
    typeof receipt !== 'object' ||
    receipt === null ||
    !('viewerId' in receipt) ||
    typeof receipt.viewerId !== 'string' ||
    !UNREAD_OWNER.test(receipt.viewerId)
  )
    return { kind: 'unavailable' };
  if (receipt.viewerId !== expectedOwner) return { kind: 'retired' };
  const count = nativeUnreadCount(receipt);
  return count === null
    ? { kind: 'unavailable' }
    : { kind: 'confirmed', owner: expectedOwner, count };
}

/** Old polls cannot overtake a newer native event. A proved owner mismatch always retires old scope. */
export function reconcileBadge(state: BadgeState, revision: number, read: BadgeRead): BadgeState {
  if (state.freshness === 'retired') return state;
  if (read.kind === 'retired' || (read.kind === 'confirmed' && read.owner !== state.owner)) {
    return { ...state, count: null, freshness: 'retired', revision: state.revision + 1 };
  }
  if (state.revision !== revision) return state;
  return nextBadge(state, read.kind === 'confirmed' ? unreadCount(read.count) : null);
}
