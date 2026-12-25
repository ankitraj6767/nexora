import type { RelationshipResponse } from './types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** A missing/malformed/denied personalized relationship read is not a false relationship. */
export function isGraphRelationship(value: unknown): value is RelationshipResponse {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  const hasFriendPending = Object.hasOwn(candidate, 'friendRequestPending');
  const hasFriendId = Object.hasOwn(candidate, 'outgoingFriendRequestId');
  // The additive server projection is a pair, never two separately inferred facts.
  if (hasFriendPending !== hasFriendId) return false;
  if (hasFriendPending) {
    if (typeof candidate.friendRequestPending !== 'boolean') return false;
    if (candidate.friendRequestPending) {
      if (!isId(candidate.outgoingFriendRequestId) || candidate.friends === true) return false;
    } else if (candidate.outgoingFriendRequestId !== null) return false;
  }
  return (
    (candidate.followPending === undefined ||
      (typeof candidate.followPending === 'boolean' &&
        !(candidate.followPending && candidate.following === true))) &&
    ['following', 'followedBy', 'friends', 'closeFriend', 'muted'].every(
      (key) => typeof candidate[key] === 'boolean',
    )
  );
}

/**
 * Prefer the authoritative own outgoing relationship receipt. The separately read profile may
 * have captured an older outgoing request, or an incoming request before a reciprocal send.
 * Incoming remains an explicitly authorized own-profile receipt, never inferred from the pair.
 */
export function friendRequestProjection(
  relationship: unknown,
  profile: { outgoingFriendRequestId?: unknown; incomingFriendRequestId?: unknown },
): { outgoingRequestId?: string; incomingRequestId?: string } | null {
  if (!isGraphRelationship(relationship)) return null;
  if (relationship.friends) return {};
  const modern = Object.hasOwn(relationship, 'friendRequestPending');
  let outgoingRequestId: string | undefined;
  if (modern) {
    if (relationship.friendRequestPending && isId(relationship.outgoingFriendRequestId)) {
      // Outgoing and incoming requests cannot coexist; never use an older inbound profile
      // value to shadow the current authorized outgoing cancel control.
      return { outgoingRequestId: relationship.outgoingFriendRequestId };
    }
  } else {
    const legacy = profile.outgoingFriendRequestId;
    if (legacy !== undefined && legacy !== null) {
      if (!isId(legacy)) return null;
      outgoingRequestId = legacy;
    }
  }
  const incoming = profile.incomingFriendRequestId;
  if (incoming !== undefined && incoming !== null) {
    if (!isId(incoming) || outgoingRequestId) return null;
    return { incomingRequestId: incoming };
  }
  return outgoingRequestId ? { outgoingRequestId } : {};
}

/** Pending UI state belongs to both authenticated viewer and actual target, never a reusable handle. */
export function relationshipActionKey(viewerId: string | undefined, targetId: string): string {
  return JSON.stringify([viewerId ?? null, targetId]);
}
