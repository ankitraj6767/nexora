'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { StoryView } from '@/lib/types';

/**
 * Story creation and view-tracking.
 *
 * Only text stories are creatable from the web client today, and that is honest rather than a stub:
 * image and video stories need the signed-URL media upload flow, which the web client does not have
 * wired yet. A text story needs no media, so it is fully supported end-to-end.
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
