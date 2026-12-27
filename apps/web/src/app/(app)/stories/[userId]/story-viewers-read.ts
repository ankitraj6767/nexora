'use server';
import { api, ApiError } from '@/lib/api';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import { exactOwnStory, storyArchiveCursor, storyArchiveOwner } from '@/lib/story-archive-receipt';
import { exactStoryViewers, type StoryViewersPage } from '@/lib/story-viewers-receipt';
export type StoryViewersReceipt =
  | { kind: 'ready'; owner: string; storyId: string; createdAt: string; value: StoryViewersPage }
  | { kind: 'retired' }
  | { kind: 'unavailable' };
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
export async function readOwnStoryViewers(
  owner: string,
  storyId: string,
  createdAt: string,
  cursor?: string,
): Promise<StoryViewersReceipt> {
  if (!storyArchiveOwner(owner) || !storyArchiveOwner(storyId) || !canonicalInboxBefore(createdAt))
    return { kind: 'retired' };
  if (cursor !== undefined && !storyArchiveCursor(cursor)) return { kind: 'unavailable' };
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', readScope);
    if (me?.userId !== owner) return { kind: 'retired' };
  } catch {
    return { kind: 'retired' };
  }
  const path = `/api/v1/stories/${storyId}`;
  try {
    const story = await api<unknown>(path, readScope);
    if (!exactOwnStory(story, owner) || story.id !== storyId || story.createdAt !== createdAt)
      return { kind: 'retired' };
    const receipt = exactStoryViewers(
      await api<unknown>(
        `/api/v1/stories/${storyId}/viewers?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        readScope,
      ),
      owner,
      cursor,
    );
    return receipt
      ? { kind: 'ready', owner, storyId, createdAt, value: receipt }
      : { kind: 'unavailable' };
  } catch (error) {
    return error instanceof ApiError && [401, 403, 404].includes(error.status)
      ? { kind: 'retired' }
      : { kind: 'unavailable' };
  }
}
