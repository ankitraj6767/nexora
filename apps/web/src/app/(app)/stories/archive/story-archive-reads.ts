'use server';
import { api, ApiError } from '@/lib/api';
import {
  exactOwnHighlightDetail,
  exactOwnHighlights,
  exactOwnStoryArchive,
  storyArchiveCursor,
  storyArchiveOwner,
  type OwnStoryArchivePage,
} from '@/lib/story-archive-receipt';
import type { StoryHighlightDetail, StoryHighlightView } from '@/lib/types';
type Read<T> = { kind: 'ready'; owner: string; value: T } | { kind: 'retired' | 'unavailable' };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;

async function currentOwner(owner: string): Promise<boolean> {
  if (!storyArchiveOwner(owner)) return false;
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', scope);
    return me?.userId === owner;
  } catch {
    return false;
  }
}
function failure(error: unknown): { kind: 'retired' | 'unavailable' } {
  return {
    kind:
      error instanceof ApiError && [401, 403, 404].includes(error.status)
        ? 'retired'
        : 'unavailable',
  };
}
export async function readOwnStoryArchive(
  owner: string,
  cursor?: string,
): Promise<Read<OwnStoryArchivePage>> {
  if (cursor !== undefined && !storyArchiveCursor(cursor)) return { kind: 'unavailable' };
  if (!(await currentOwner(owner))) return { kind: 'retired' };
  try {
    const value = exactOwnStoryArchive(
      await api<unknown>(
        `/api/v1/stories/archive?limit=30${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
        scope,
      ),
      owner,
      cursor,
    );
    return value ? { kind: 'ready', owner, value } : { kind: 'unavailable' };
  } catch (error) {
    return failure(error);
  }
}
export async function readOwnHighlights(owner: string): Promise<Read<StoryHighlightView[]>> {
  if (!(await currentOwner(owner))) return { kind: 'retired' };
  try {
    const value = exactOwnHighlights(
      await api<unknown>(`/api/v1/stories/users/${owner}/highlights`, scope),
      owner,
    );
    return value ? { kind: 'ready', owner, value } : { kind: 'unavailable' };
  } catch (error) {
    return failure(error);
  }
}
export async function readOwnHighlight(
  owner: string,
  id: string,
): Promise<Read<StoryHighlightDetail>> {
  if (!storyArchiveOwner(id)) return { kind: 'unavailable' };
  if (!(await currentOwner(owner))) return { kind: 'retired' };
  try {
    const value = exactOwnHighlightDetail(
      await api<unknown>(`/api/v1/stories/highlights/${id}`, scope),
      owner,
      id,
    );
    return value ? { kind: 'ready', owner, value } : { kind: 'unavailable' };
  } catch (error) {
    return failure(error);
  }
}
