import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { storyArchiveOwner } from '@/lib/story-archive-receipt';
import {
  exactCurrentHighlight,
  exactCurrentStory,
  exactStoryAuthorFrames,
  exactStoryTray,
} from '@/lib/story-route-receipt';
import type { StoryHighlightDetail, StoryTrayEntry, StoryView } from '@/lib/types';
type Read<T> = { kind: 'ready'; viewerId: string; value: T } | { kind: 'hidden' | 'unavailable' };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
async function currentViewer(): Promise<string | null> {
  try {
    // Match the exact current authenticated actor to the request-cached app-shell actor.
    // If either cannot be proved, no story-content read occurs at all.
    const expected = await getViewer();
    if (expected.kind !== 'signed-in' || !storyArchiveOwner(expected.me?.userId)) return null;
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', scope);
    return me?.userId === expected.me.userId ? expected.me.userId : null;
  } catch {
    return null;
  }
}
async function currentRead<T>(
  path: string,
  parse: (value: unknown, viewer: string) => T | null,
): Promise<Read<T>> {
  const viewerId = await currentViewer();
  if (!viewerId) return { kind: 'unavailable' };
  try {
    const result = parse(await api<unknown>(path, scope), viewerId);
    return result === null ? { kind: 'unavailable' } : { kind: 'ready', viewerId, value: result };
  } catch (error) {
    return {
      kind:
        error instanceof ApiError && [400, 404, 410].includes(error.status)
          ? 'hidden'
          : 'unavailable',
    };
  }
}
export async function readStoryTray(): Promise<Read<StoryTrayEntry[]>> {
  return currentRead('/api/v1/stories/tray', exactStoryTray);
}
export async function readStoryAuthor(author: string): Promise<Read<StoryView[]>> {
  if (!storyArchiveOwner(author)) return { kind: 'hidden' };
  return currentRead(`/api/v1/stories/users/${author}`, (value, viewer) =>
    exactStoryAuthorFrames(value, viewer, author),
  );
}
export async function readStoryById(id: string): Promise<Read<StoryView>> {
  if (!storyArchiveOwner(id)) return { kind: 'hidden' };
  return currentRead(`/api/v1/stories/${id}`, (value, viewer) =>
    exactCurrentStory(value, viewer, { id }),
  );
}
export async function readStoryHighlight(id: string): Promise<Read<StoryHighlightDetail>> {
  if (!storyArchiveOwner(id)) return { kind: 'hidden' };
  return currentRead(`/api/v1/stories/highlights/${id}`, (value, viewer) =>
    exactCurrentHighlight(value, viewer, id),
  );
}
