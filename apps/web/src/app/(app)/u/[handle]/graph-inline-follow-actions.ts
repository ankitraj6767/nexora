'use server';

import { api, ApiError } from '@/lib/api';
import type { ProfileView, RelationshipResponse, FollowResponse } from '@/lib/types';

export type InlineFollowState = { following: boolean; pending: boolean };
export type InlineFollowResult =
  | { kind: 'ready'; state: InlineFollowState }
  | { kind: 'unavailable' | 'retired' | 'changed' };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const exactRead = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
const unavailable = { kind: 'unavailable' } as const;

async function checkOwner(
  owner: string,
  targetId: string,
): Promise<'current' | 'unavailable' | 'retired'> {
  if (
    typeof owner !== 'string' ||
    typeof targetId !== 'string' ||
    !uuid.test(owner) ||
    !uuid.test(targetId) ||
    owner.toLowerCase() === targetId.toLowerCase()
  )
    return 'retired';
  try {
    const me = await api<ProfileView>('/api/v1/users/me', exactRead);
    return me?.userId === owner ? 'current' : 'retired';
  } catch (error) {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
      ? 'retired'
      : 'unavailable';
  }
}

async function readExactRelationship(targetId: string): Promise<InlineFollowState | null> {
  const receipt = await api<RelationshipResponse>(
    `/api/v1/graph/relationship/${targetId}`,
    exactRead,
  );
  if (
    typeof receipt?.following !== 'boolean' ||
    typeof receipt.followPending !== 'boolean' ||
    (receipt.following && receipt.followPending)
  )
    return null;
  return { following: receipt.following, pending: receipt.followPending };
}

/** No fanout: read only the explicitly selected visible row's current relationship. */
export async function readGraphFollowState(
  targetId: string,
  owner: string,
): Promise<InlineFollowResult> {
  const scope = await checkOwner(owner, targetId);
  if (scope !== 'current') return { kind: scope };
  try {
    const state = await readExactRelationship(targetId);
    return state ? { kind: 'ready', state } : unavailable;
  } catch {
    return unavailable;
  }
}

/** The existing native desired-state operations, with exact receipt and no retry or inferred toggle. */
export async function changeGraphFollowState(
  targetId: string,
  owner: string,
  operation: 'follow' | 'unfollow',
  expected: InlineFollowState,
): Promise<InlineFollowResult> {
  if (
    typeof expected?.following !== 'boolean' ||
    typeof expected.pending !== 'boolean' ||
    (expected.following && expected.pending) ||
    (operation !== 'follow' && operation !== 'unfollow') ||
    (expected.following || expected.pending) !== (operation === 'unfollow')
  )
    return unavailable;
  const scope = await checkOwner(owner, targetId);
  if (scope !== 'current') return { kind: scope };
  try {
    // The user reviewed a specific outgoing state. A pending approval may have become active
    // since then; do not turn Withdraw into Unfollow. This is a current read, not atomic CAS.
    const observed = await readExactRelationship(targetId);
    if (!observed) return unavailable;
    if (observed.following !== expected.following || observed.pending !== expected.pending)
      return { kind: 'changed' };
    if (operation === 'follow') {
      const receipt = await api<FollowResponse>(`/api/v1/graph/follows/${targetId}`, {
        ...exactRead,
        method: 'POST',
      });
      if (
        typeof receipt?.following !== 'boolean' ||
        typeof receipt.pending !== 'boolean' ||
        receipt.following === receipt.pending
      )
        return unavailable;
      return { kind: 'ready', state: { following: receipt.following, pending: receipt.pending } };
    }
    await api<void>(`/api/v1/graph/follows/${targetId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { kind: 'ready', state: { following: false, pending: false } };
  } catch {
    return unavailable;
  }
}
