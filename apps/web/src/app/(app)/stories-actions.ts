'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { StoryView } from '@/lib/types';

/**
 * Story creation and view-tracking.
 *
 * Text stories post directly; photo and video stories upload through the same signed-URL flow as post photos
 * first, then post the asset id (`createMediaStory`).
 */

export interface CreateStoryState {
  error?: string;
}

/** Reads a text field safely: a non-string entry is treated as absent, not coerced to "[object Object]". */
function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export async function createTextStory(
  _previous: CreateStoryState,
  formData: FormData,
): Promise<CreateStoryState> {
  const textBody = field(formData, 'textBody');
  const background = field(formData, 'background');
  const audience = field(formData, 'audience') || 'FOLLOWERS';

  if (!textBody) {
    return { error: 'Write something for your story.' };
  }

  try {
    await api<StoryView>('/api/v1/stories', {
      method: 'POST',
      body: {
        kind: 'TEXT',
        textBody,
        ...(background ? { background } : {}),
        audience,
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not post your story. Try again.' };
  }

  revalidatePath('/stories');
  redirect('/stories');
}

/**
 * Marks a story watched. Fire-and-forget from the viewer: a failed view-mark must not interrupt
 * watching, so this swallows errors.
 */
export async function markStoryViewed(storyId: string, completed: boolean): Promise<void> {
  try {
    await api<void>(`/api/v1/stories/${encodeURIComponent(storyId)}/views`, {
      method: 'POST',
      body: { completed },
    });
  } catch {
    // Non-fatal telemetry.
  }
}

/**
 * Posts a photo or video story from an uploaded asset. The server checks the asset is the caller's and matches the
 * kind; a video keeps transcoding after this returns and plays once it is ready.
 */
export async function createMediaStory(input: {
  mediaAssetId: string;
  video: boolean;
  caption: string;
  audience: string;
  altText: string;
}): Promise<CreateStoryState> {
  try {
    if (input.altText.trim()) {
      await api(`/api/v1/media/${encodeURIComponent(input.mediaAssetId)}/alt-text`, {
        method: 'PATCH',
        body: { altText: input.altText.trim() },
      });
    }
    await api<StoryView>('/api/v1/stories', {
      method: 'POST',
      body: {
        kind: input.video ? 'VIDEO' : 'PHOTO',
        mediaAssetId: input.mediaAssetId,
        ...(input.caption.trim() ? { textBody: input.caption.trim() } : {}),
        audience: input.audience || 'FOLLOWERS',
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not post your story. Try again.' };
  }
  revalidatePath('/stories');
  redirect('/stories');
}

export interface StoryViewerRow {
  userId: string;
  handle?: string;
  displayName?: string;
  viewedAt: string;
  completed: boolean;
}

/**
 * Who viewed one of the viewer's own stories — `GET /stories/{id}/viewers`, the same endpoint the mobile app's
 * viewer sheet uses. Author-only on the server (anyone else gets a 404), so this is only offered on frames
 * that carry a `viewCount`, which the server sends only to the author.
 */
export async function storyViewers(
  storyId: string,
  cursor?: string,
): Promise<{ ok: boolean; error?: string; items?: StoryViewerRow[]; nextCursor?: string }> {
  try {
    const page = await api<{ items: StoryViewerRow[]; nextCursor?: string | null }>(
      `/api/v1/stories/${encodeURIComponent(storyId)}/viewers?limit=50${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
      }`,
    );
    return { ok: true, items: page.items, nextCursor: page.nextCursor ?? undefined };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: 'We could not load who viewed this story.' };
  }
}
