import { canonicalInboxBefore } from './inbox-navigation';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export type DirectPresenceScope = { owner: string; conversationId: string; peerId: string };
export type PresenceSignal = { online: true } | { lastSeen: string };
export type PresenceReceipt = { scope: DirectPresenceScope; signal: PresenceSignal | null };

export function exactPresenceScope(value: unknown): DirectPresenceScope | null {
  if (
    !record(value) ||
    !uuid(value.owner) ||
    !uuid(value.conversationId) ||
    !uuid(value.peerId) ||
    value.owner === value.peerId
  )
    return null;
  return { owner: value.owner, conversationId: value.conversationId, peerId: value.peerId };
}

/** Only the directly visible current active pair. Never infer the sender's hidden request state. */
export function directPresenceScope(
  conversation: unknown,
  owner: unknown,
  conversationId: unknown,
): DirectPresenceScope | null {
  if (
    !record(conversation) ||
    !uuid(owner) ||
    !uuid(conversationId) ||
    conversation.id !== conversationId ||
    conversation.type !== 'DIRECT' ||
    conversation.readOnly !== false ||
    conversation.ownRole !== 'MEMBER' ||
    !Array.isArray(conversation.participants) ||
    conversation.participants.length !== 2
  )
    return null;
  if (
    conversation.request != null &&
    (!record(conversation.request) ||
      conversation.request.state !== 'ACCEPTED' ||
      conversation.request.incoming !== true)
  )
    return null;
  const people = conversation.participants as unknown[];
  if (
    !people.every(
      (row) => record(row) && uuid(row.userId) && row.left === false && row.admin === false,
    )
  )
    return null;
  const self = people.find((row) => record(row) && row.userId === owner);
  const peer = people.find((row) => record(row) && row.userId !== owner);
  if (
    !self ||
    !record(peer) ||
    !uuid(peer.userId) ||
    typeof peer.handle !== 'string' ||
    !/^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/.test(peer.handle) ||
    /\.\.|__|\._|_\./.test(peer.handle)
  )
    return null;
  return { owner, conversationId, peerId: peer.userId };
}

function lastActive(value: unknown, now: number): string | null {
  const instant = canonicalInboxBefore(value);
  return instant && Date.parse(instant) <= now ? instant : null;
}

/** Native visible means online authorization only; last-active is independently shared.
 * False+null covers hidden, offline and unknown, so emits no status, not an offline claim. */
export function nativePresenceSignal(
  value: unknown,
  peerId: string,
  now: number,
): PresenceSignal | null | undefined {
  if (!record(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, peerId))
    return undefined;
  const row = value[peerId];
  if (
    !record(row) ||
    typeof row.visible !== 'boolean' ||
    typeof row.online !== 'boolean' ||
    (row.online && !row.visible)
  )
    return undefined;
  const seen = row.lastSeen == null ? null : lastActive(row.lastSeen, now);
  if (row.lastSeen != null && !seen) return undefined;
  if (row.online) return { online: true };
  return seen ? { lastSeen: seen } : null;
}

export function presenceReceipt(
  value: unknown,
  expected: DirectPresenceScope,
  now: number,
): PresenceReceipt | null {
  if (!record(value)) return null;
  const scope = exactPresenceScope(value.scope);
  if (
    scope?.owner !== expected.owner ||
    scope.conversationId !== expected.conversationId ||
    scope.peerId !== expected.peerId
  )
    return null;
  const raw = value.signal;
  if (raw === null) return { scope, signal: null };
  if (!record(raw) || Object.keys(raw).length !== 1) return null;
  if (raw.online === true) return { scope, signal: { online: true } };
  const seen = lastActive(raw.lastSeen, now);
  return seen ? { scope, signal: { lastSeen: seen } } : null;
}
