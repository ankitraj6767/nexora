'use server';
import { api } from '@/lib/api';
import { createHash } from 'node:crypto';
import { verifyCurrentStepUpScope } from '../../../settings/security/step-up-actions';
import {
  allowedEffectiveAudience,
  sameStandaloneContent,
  standaloneAudience,
  standaloneSnapshot,
  standaloneContentKey,
  standaloneRevision,
  standaloneUuid,
} from '@/lib/standalone-audience';
import type { StandaloneAudience, StandaloneSnapshot } from '@/lib/standalone-audience';
const exact = {
  expectedStatus: 200,
  noRetry: true,
  rejectRedirect: true,
  cache: 'no-store',
} as const;
type SnapshotRead =
  | { kind: 'ready'; snapshot: StandaloneSnapshot }
  | { kind: 'retired' | 'unavailable' };
export type AudienceRead =
  | { kind: 'ready'; audience: StandaloneAudience; revision: string }
  | { kind: 'retired' | 'unavailable' };
export type AudienceSave =
  | { kind: 'saved'; audience: StandaloneAudience }
  | { kind: 'retired' | 'review' | 'invalid' | 'contentChanged' };
async function scope(
  ownerId: string,
  binding: string,
): Promise<'ready' | 'retired' | 'unavailable'> {
  try {
    const result = await verifyCurrentStepUpScope(ownerId, binding);
    return result.ok ? 'ready' : result.code === 'STEP_UP_OWNER_STALE' ? 'retired' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
async function current(postId: string, ownerId: string, binding: string): Promise<SnapshotRead> {
  if (!standaloneUuid.test(postId) || !standaloneUuid.test(ownerId)) return { kind: 'unavailable' };
  const before = await scope(ownerId, binding);
  if (before !== 'ready') return { kind: before };
  let snapshot: StandaloneSnapshot | null = null;
  try {
    snapshot = standaloneSnapshot(
      await api<unknown>(`/api/v1/posts/${postId}`, exact),
      postId,
      ownerId,
    );
  } catch {
    /* Unavailable is never a guessed audience. */
  }
  const after = await scope(ownerId, binding);
  if (after !== 'ready') return { kind: after };
  return snapshot ? { kind: 'ready', snapshot } : { kind: 'unavailable' };
}
function revision(snapshot: StandaloneSnapshot): string {
  return createHash('sha256').update(standaloneContentKey(snapshot)).digest('hex');
}
/** A read-only explicit review returns the current stored audience and a reviewed content digest, not raw content or asset URLs. */
export async function readStandaloneAudience(
  postId: string,
  ownerId: string,
  binding: string,
): Promise<AudienceRead> {
  const read = await current(postId, ownerId, binding);
  return read.kind === 'ready'
    ? { kind: 'ready', audience: read.snapshot.audience, revision: revision(read.snapshot) }
    : read;
}
export async function saveStandaloneAudience(
  postId: string,
  ownerId: string,
  binding: string,
  expected: StandaloneAudience,
  requested: StandaloneAudience,
  reviewedRevision: string,
): Promise<AudienceSave> {
  if (
    !standaloneAudience(expected) ||
    !standaloneAudience(requested) ||
    expected === requested ||
    !standaloneRevision(reviewedRevision)
  )
    return { kind: 'invalid' };
  const before = await current(postId, ownerId, binding);
  if (before.kind === 'retired') return { kind: 'retired' };
  if (before.kind !== 'ready' || before.snapshot.audience !== expected) return { kind: 'review' };
  // Client reviewed content is a stale-view guard, not a native CAS over body or attachments.
  if (revision(before.snapshot) !== reviewedRevision) return { kind: 'contentChanged' };
  let receipt: StandaloneSnapshot | null = null;
  try {
    receipt = standaloneSnapshot(
      await api<unknown>(`/api/v1/posts/${postId}/standalone-audience`, {
        ...exact,
        method: 'PATCH',
        body: { expectedAudience: expected, audience: requested },
      }),
      postId,
      ownerId,
    );
  } catch {
    /* Conflicts and uncertain writes require review; never replay. */
  }
  if (
    !receipt ||
    !allowedEffectiveAudience(receipt.audience, requested) ||
    !sameStandaloneContent(before.snapshot, receipt)
  )
    return { kind: (await scope(ownerId, binding)) === 'retired' ? 'retired' : 'review' };
  const stored = await current(postId, ownerId, binding);
  if (stored.kind === 'retired') return { kind: 'retired' };
  return stored.kind === 'ready' &&
    stored.snapshot.audience === receipt.audience &&
    sameStandaloneContent(receipt, stored.snapshot)
    ? { kind: 'saved', audience: stored.snapshot.audience }
    : { kind: 'review' };
}
