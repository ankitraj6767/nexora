import type { RelationshipResponse } from './types';

/** A missing/malformed/denied personalized relationship read is not a false relationship. */
export function isGraphRelationship(value: unknown): value is RelationshipResponse {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.followPending === undefined ||
      (typeof candidate.followPending === 'boolean' &&
        !(candidate.followPending && candidate.following === true))) &&
    ['following', 'followedBy', 'friends', 'closeFriend', 'muted'].every(
      (key) => typeof candidate[key] === 'boolean',
    )
  );
}

/** Pending UI state belongs to both authenticated viewer and actual target, never a reusable handle. */
export function relationshipActionKey(viewerId: string | undefined, targetId: string): string {
  return JSON.stringify([viewerId ?? null, targetId]);
}
