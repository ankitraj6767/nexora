'use server';
import { api, ApiError } from '@/lib/api';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import { exactOwnStory, storyArchiveOwner } from '@/lib/story-archive-receipt';
import type { StoryKind } from '@/lib/types';
import { readOwnStoryArchive } from '../archive/story-archive-reads';
export type StoryDeleteReceipt = { kind: 'confirmed' | 'review' | 'retired' | 'rejected' };
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
/** Selected story, not a highlight: native204 and exact selected own 404, then fresh own
 * live set and current archive page. A page's absence is not proof of all archive history. */
export async function deleteOwnStory(input: {
  owner: string;
  storyId: string;
  createdAt: string;
  kind: StoryKind;
}): Promise<StoryDeleteReceipt> {
  if (typeof input !== 'object' || input === null) return { kind: 'rejected' };
  if (!storyArchiveOwner(input.owner)) return { kind: 'retired' };
  if (
    !storyArchiveOwner(input.storyId) ||
    !canonicalInboxBefore(input.createdAt) ||
    !['TEXT', 'PHOTO', 'VIDEO'].includes(input.kind)
  )
    return { kind: 'rejected' };
  const { owner, storyId, createdAt, kind } = input;
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', readScope);
    if (me?.userId !== owner) return { kind: 'retired' };
  } catch {
    return { kind: 'retired' };
  }
  const path = `/api/v1/stories/${storyId}`;
  try {
    const before = await api<unknown>(path, readScope);
    if (
      !exactOwnStory(before, owner) ||
      before.id !== storyId ||
      before.createdAt !== createdAt ||
      before.kind !== kind
    )
      return { kind: 'review' };
    const removed = await api<unknown>(path, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    if (removed !== undefined) return { kind: 'review' };
    try {
      await api<unknown>(path, readScope);
      // Native selected story still exists: never declare removed from a guessed list.
      return { kind: 'review' };
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404 || error.code !== 'STORY_NOT_FOUND')
        return { kind: 'review' };
    }
    const archive = await readOwnStoryArchive(owner);
    if (
      archive.kind !== 'ready' ||
      archive.owner !== owner ||
      archive.value.items.some((row) => row.id === storyId)
    )
      return { kind: 'review' };
    const live = await api<unknown>(`/api/v1/stories/users/${owner}`, readScope);
    if (!Array.isArray(live) || live.length > 100) return { kind: 'review' };
    const ids = new Set<string>();
    for (const row of live as unknown[]) {
      if (!exactOwnStory(row, owner) || row.id === storyId || ids.has(row.id))
        return { kind: 'review' };
      ids.add(row.id);
    }
    return { kind: 'confirmed' };
  } catch {
    return { kind: 'review' };
  }
}
