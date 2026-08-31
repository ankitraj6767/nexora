'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import type { Audience, PostView } from '@/lib/types';

/**
 * Composer and content-management actions.
 *
 * These are the studio's only write paths, so they are the narrowest possible. The composer sends
 * plain text and an audience; the server extracts mentions, hashtags and links into offset spans, so
 * this must not send markup and must not expect any back.
 */

const AUDIENCES: readonly Audience[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
];

export interface ComposerState {
  error?: string;
  /** Set on success so the client can clear the textarea and show confirmation. */
  createdId?: string;
}

export async function createPost(
  _previous: ComposerState,
  formData: FormData,
): Promise<ComposerState> {
  const body = formString(formData, 'body');
  const audienceRaw = formString(formData, 'audience');
  const audience = (AUDIENCES as readonly string[]).includes(audienceRaw)
    ? (audienceRaw as Audience)
    : 'PUBLIC';

  /*
   * Which identity is publishing. Empty means the account itself.
   *
   * Not validated against the caller's pages here, deliberately. The server decides — it holds the role
   * model, and a check here would be a second copy of it that can only ever be more permissive. What this
   * does do is send the field only when it is set, because `authorPageId: ''` is not the same request as
   * omitting it.
   */
  const authorPageId = formString(formData, 'authorPageId');

  if (!body) {
    // The API allows a media-only post, but the studio composer is text-only for now, so an empty
    // body here is a user error rather than a valid post.
    return { error: 'Write something to post.' };
  }

  let created: PostView;
  try {
    created = await api<PostView>('/api/v1/posts', {
      method: 'POST',
      body: authorPageId
        ? // A page post is always PUBLIC and the server refuses anything else rather than reconciling it,
          // so the audience is not sent at all here. Sending the composer's selected audience would turn
          // "post as my page" into a validation error whenever the selector happened to be on Followers.
          { body, authorPageId }
        : { body, audience },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  // The list on this screen is a server component; revalidate so the new post appears without a
  // client-side refetch.
  revalidatePath('/content');
  return { createdId: created.id };
}

export interface DeleteState {
  error?: string;
  deletedId?: string;
}

export async function deletePost(_previous: DeleteState, formData: FormData): Promise<DeleteState> {
  const postId = formString(formData, 'postId');
  if (!postId) {
    return { error: 'Nothing to delete.' };
  }

  try {
    await api<void>(`/api/v1/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  revalidatePath('/content');
  return { deletedId: postId };
}
