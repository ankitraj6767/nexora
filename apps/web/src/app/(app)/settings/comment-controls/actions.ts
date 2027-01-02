'use server';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { changedBaseline, changedControls, exactControls, matchesChanges } from './receipt';
import type { Controls } from './receipt';
export type ReadResult =
  | { kind: 'ready'; value: Controls }
  | { kind: 'retired' | 'denied' | 'unavailable' };
export type SaveResult =
  | { kind: 'saved'; value: Controls }
  | { kind: 'retired' | 'review' | 'invalid' };
const exact = {
  expectedStatus: 200,
  noRetry: true,
  rejectRedirect: true,
  cache: 'no-store',
} as const;
async function scope(
  userId: string,
  binding: string,
): Promise<'ready' | 'retired' | 'unavailable'> {
  try {
    const result = await verifyCurrentStepUpScope(userId, binding);
    return result.ok ? 'ready' : result.code === 'STEP_UP_OWNER_STALE' ? 'retired' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
/** Same session/owner must still be current after the own native read. No guessed defaults. */
export async function readCommentControls(userId: string, binding: string): Promise<ReadResult> {
  const before = await scope(userId, binding);
  if (before !== 'ready') return { kind: before };
  let result: ReadResult;
  try {
    const value = exactControls(await api<unknown>('/api/v1/comments/controls', exact));
    result = value ? { kind: 'ready', value } : { kind: 'unavailable' };
  } catch (error) {
    result =
      error instanceof ApiError && error.status === 403
        ? { kind: 'denied' }
        : { kind: 'unavailable' };
  }
  const after = await scope(userId, binding);
  return after === 'ready' ? result : { kind: after };
}
/** A fresh selected-field preflight reduces stale overwrite; not an atomic compare-and-set. Only
 * explicitly changed fields are sent, so unrelated concurrent changes remain native-owned. */
export async function saveCommentControls(
  userId: string,
  binding: string,
  baseline: Controls,
  draft: Controls,
): Promise<SaveResult> {
  const original = exactControls(baseline),
    desired = exactControls(draft);
  if (!original || !desired) return { kind: 'invalid' };
  const changes = changedControls(original, desired);
  if (Object.keys(changes).length === 0) return { kind: 'invalid' };
  const fresh = await readCommentControls(userId, binding);
  if (fresh.kind === 'retired') return { kind: 'retired' };
  if (fresh.kind !== 'ready' || !matchesChanges(fresh.value, changedBaseline(original, changes)))
    return { kind: 'review' };
  let acknowledged = false;
  try {
    const value = exactControls(
      await api<unknown>('/api/v1/comments/controls', { ...exact, method: 'PATCH', body: changes }),
    );
    acknowledged = !!value && matchesChanges(value, changes);
  } catch {
    /* An ambiguous write is never replayed. */
  }
  if (!acknowledged) {
    return { kind: (await scope(userId, binding)) === 'retired' ? 'retired' : 'review' };
  }
  const stored = await readCommentControls(userId, binding);
  if (stored.kind === 'retired') return { kind: 'retired' };
  return stored.kind === 'ready' && matchesChanges(stored.value, changes)
    ? { kind: 'saved', value: stored.value }
    : { kind: 'review' };
}
