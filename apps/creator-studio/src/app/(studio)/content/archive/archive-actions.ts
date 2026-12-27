'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../post-receipt';
import { samePersistedTransitionTime } from '../persisted-transition-time';
import {
  archiveSnapshot,
  expectedArchiveState,
  sameArchiveContext,
  sameArchiveSnapshot,
  type ArchiveSnapshot,
  type ArchiveVerb,
} from './archive-receipt';

type Result = {
  snapshot?: ArchiveSnapshot;
  baseline?: ArchiveSnapshot;
  error?: string;
  check?: true;
  refresh?: true;
};
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
async function current(postId: string): Promise<ArchiveSnapshot | null> {
  if (!isUuid(postId)) return null;
  const owner = ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
  if (!owner) return null;
  return archiveSnapshot(
    await api<unknown>('/api/v1/posts/' + encodeURIComponent(postId), READ),
    owner,
    postId,
  );
}
export async function readArchiveCurrent(postId: string): Promise<Result> {
  try {
    const snapshot = await current(postId);
    return snapshot
      ? { snapshot }
      : { error: 'The selected personal post could not be confirmed.' };
  } catch {
    return { error: 'The current post could not be read.' };
  }
}
export async function changeArchive(target: ArchiveSnapshot, verb: ArchiveVerb): Promise<Result> {
  if (
    !target ||
    !isUuid(target.postId) ||
    !isUuid(target.authorId) ||
    !Array.isArray(target.mediaIds) ||
    (verb !== 'archive' && verb !== 'restore') ||
    expectedArchiveState(target, verb)
  )
    return { error: 'Review the selected post again first.', refresh: true };
  let prior: ArchiveSnapshot | null;
  try {
    prior = await current(target.postId);
  } catch {
    return { error: 'We could not check the current post. No change was attempted.' };
  }
  if (!prior || !sameArchiveSnapshot(prior, target))
    return {
      error: 'The selected post changed. No change was attempted. Refresh the list.',
      refresh: true,
    };
  const unknown: Result = {
    error: 'The post status could not be confirmed. Check the current post before trying again.',
    check: true,
    baseline: prior,
  };
  const path = '/api/v1/posts/' + encodeURIComponent(prior.postId);
  let receipt: ArchiveSnapshot | null;
  try {
    receipt = archiveSnapshot(
      await api<unknown>(path + '/archive', {
        method: verb === 'archive' ? 'PUT' : 'DELETE',
        expectedStatus: 200,
      }),
      prior.authorId,
      prior.postId,
    );
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![408, 404, 409].includes(error.status)
    )
      return { error: error.readable };
    return unknown;
  }
  if (!receipt || !sameArchiveContext(prior, receipt) || !expectedArchiveState(receipt, verb))
    return unknown;
  try {
    const readback = archiveSnapshot(await api<unknown>(path, READ), prior.authorId, prior.postId);
    return readback &&
      sameArchiveContext(receipt, readback) &&
      samePersistedTransitionTime(receipt.archivedAt, readback.archivedAt)
      ? { snapshot: readback }
      : unknown;
  } catch {
    return unknown;
  }
}
