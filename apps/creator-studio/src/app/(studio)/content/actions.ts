'use server';

import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import type { Audience } from '@/lib/types';
import { checkedPostReceipt, isUuid, ownAuthorId, type ExpectedPost } from './post-receipt';
import { placeFormValue } from './place-draft';
import { pageReplyScopeAllowed, privacyFormValue } from './post-privacy';
import { pollFormValue, pollOptionsLimit } from './poll-draft';
import { SCHEDULE_FORBIDDEN } from './schedule-copy';
import {
  MEDIA_PAGE_LIMIT,
  mediaLimit,
  parseOwnedMediaPage,
  readRequestedMedia,
  validLibraryCursor,
  type OwnedMediaPage,
  type RequestedMedia,
} from './owned-media';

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
  /** The server's message for the schedule time specifically, shown under the time input. */
  scheduleError?: string;
  /** Set on success so the client can clear the textarea and show confirmation. */
  createdId?: string;
  /** Set when the post was scheduled rather than published: the instant it will publish. */
  scheduledFor?: string;
  /** A write could have committed. Keep the draft and require manual readback before retrying. */
  unconfirmed?: true;
}

const POST_UNCONFIRMED =
  'We could not confirm this post with the requested settings. Check your recent and scheduled posts before trying again. Your draft is still here.';

async function readOwnedPage(cursor: string | null): Promise<OwnedMediaPage | null> {
  const query = new URLSearchParams({ limit: String(MEDIA_PAGE_LIMIT) });
  if (cursor) query.set('cursor', cursor);
  return parseOwnedMediaPage(
    await api<unknown>(`/api/v1/media/mine?${query.toString()}`, {
      method: 'GET',
      cache: 'no-store',
      expectedStatus: 200,
    }),
    cursor,
  );
}

export async function loadOwnedPostMedia(
  owner: string,
  cursor: string | null = null,
): Promise<{
  page?: OwnedMediaPage;
  ownerId?: string;
  error?: string;
  retired?: true;
}> {
  if (!isUuid(owner))
    return { error: 'Your media library identity could not be confirmed.', retired: true };
  if (!validLibraryCursor(cursor))
    return { error: 'That library page is unavailable. Start from the newest uploads.' };
  try {
    const actor = ownAuthorId(
      await api<unknown>('/api/v1/users/me', {
        method: 'GET',
        cache: 'no-store',
        expectedStatus: 200,
      }),
    );
    if (actor !== owner)
      return {
        error: 'Your account changed. Open the current media library again.',
        retired: true,
      };
  } catch {
    return {
      error: 'Your media library identity could not be confirmed. Your draft is still here.',
      retired: true,
    };
  }
  try {
    const page = await readOwnedPage(cursor);
    return page
      ? { page, ownerId: owner }
      : { error: 'We could not confirm this media library page.' };
  } catch (error) {
    return {
      error: error instanceof ApiError ? error.readable : 'We could not reach your media library.',
    };
  }
}

async function verifyReadyMedia(requested: RequestedMedia[]): Promise<string | null> {
  if (requested.length === 0) return null;
  try {
    const limit = mediaLimit(await api<unknown>('/api/v1/meta/config', { anonymous: true }));
    if (limit === null) return 'We could not confirm the media limit. No post was attempted.';
    if (requested.length > limit) return `Choose no more than ${limit} media files.`;

    // Refetch only the owner-library pages from which the creator selected these files.
    // The signed cursors are tied to this session. A moved, attached or non-ready asset must
    // be deliberately reselected; don't let the backend omit it and publish an incomplete draft.
    const pages = new Map<string | null, string[]>();
    for (const item of requested) {
      const ids = pages.get(item.sourceCursor) ?? [];
      ids.push(item.assetId);
      pages.set(item.sourceCursor, ids);
    }
    for (const [cursor, ids] of pages) {
      const page = await readOwnedPage(cursor);
      if (!page || !ids.every((id) => page.choices.some((choice) => choice.assetId === id))) {
        return 'An attachment is no longer available to use. Remove it or refresh the media picker and select it again. No post was attempted.';
      }
    }
    return null;
  } catch {
    return 'We could not verify your selected media. Your draft is still here; no post was attempted.';
  }
}

export async function createPost(
  _previous: ComposerState,
  formData: FormData,
): Promise<ComposerState> {
  // A prior uncertain response is not permission to submit another write automatically.
  if (_previous.unconfirmed && formString(formData, 'retryAfterReadback') !== 'yes') {
    return _previous;
  }
  const body = formString(formData, 'body');
  const audienceRaw = formString(formData, 'audience');
  const authorPageId = formString(formData, 'authorPageId');
  const identity = formString(formData, 'publicationIdentity');
  const intent = formString(formData, 'publicationIntent');
  const owners = formData.getAll('draftOwner');
  const draftOwner = owners[0];
  if (owners.length !== 1 || !isUuid(draftOwner))
    return {
      error:
        'Your publishing identity could not be confirmed. Your draft is still here; reload the composer.',
    };

  // The UI declares which identity it displayed. Never turn a missing page selection into a personal
  // post, or turn a missing personal audience into public. The server still authorizes page publishing.
  if (
    (identity !== 'personal' && identity !== 'page') ||
    (identity === 'personal' && authorPageId) ||
    (identity === 'page' && !isUuid(authorPageId))
  ) {
    return {
      error: 'Choose who is publishing. Reload the composer if the selection is unavailable.',
    };
  }
  if (identity === 'personal' && !(AUDIENCES as readonly string[]).includes(audienceRaw)) {
    return { error: 'Choose a valid audience before posting. No new post was attempted.' };
  }
  const audience: Audience = identity === 'page' ? 'PUBLIC' : (audienceRaw as Audience);
  const requestedPlace = placeFormValue(formData);
  if (requestedPlace.status === 'invalid')
    return { error: 'Place names can be up to 160 characters. No post was attempted.' };
  const placeName = requestedPlace.status === 'ready' ? requestedPlace.name : undefined;
  const requestedPrivacy = privacyFormValue(formData);
  if (requestedPrivacy.status === 'invalid')
    return { error: 'Choose valid reply and sharing settings. No post was attempted.' };
  const privacy = requestedPrivacy.status === 'ready' ? requestedPrivacy.privacy : undefined;
  if (identity === 'page' && privacy && !pageReplyScopeAllowed(privacy.replySettings))
    return {
      error:
        'Choose a reply setting available for page posts. Your draft is still here; no post was attempted.',
    };

  // A missing or invalid scheduled instant must never silently become a post published now.
  const scheduledRaw = formString(formData, 'scheduledFor');
  let scheduledFor: string | undefined;
  if (
    (intent !== 'now' && intent !== 'later') ||
    (intent === 'now' && scheduledRaw) ||
    (intent === 'later' && !scheduledRaw)
  ) {
    return { error: 'Choose whether to publish now or schedule a valid date and time.' };
  }
  if (intent === 'later') {
    const when = new Date(scheduledRaw);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(scheduledRaw) ||
      Number.isNaN(when.getTime())
    ) {
      return { error: 'Choose a date and time.', scheduleError: 'Choose a date and time.' };
    }
    if (identity === 'page') {
      return { error: 'Posts from a page can’t be scheduled yet.' };
    }
    scheduledFor = when.toISOString();
  }

  const media = readRequestedMedia(formData);
  if (!media) return { error: 'Choose valid, distinct files from your media library.' };
  const mediaIds = media.map((choice) => choice.assetId);
  const requestedPoll = pollFormValue(formData);
  if (requestedPoll.status === 'invalid')
    return { error: 'Choose a valid poll with distinct options. No post was attempted.' };
  const poll = requestedPoll.status === 'ready' ? requestedPoll.poll : undefined;
  if (poll && (scheduledFor || mediaIds.length > 0))
    return { error: 'A poll must be published now without media. No post was attempted.' };
  if (!body && mediaIds.length === 0 && !poll) {
    return { error: 'Write something or choose media to post.' };
  }
  // The originating browser draft and this action's authenticated principal must agree.
  // An old tab cannot silently submit as a different person, even when publishing for a page.
  let authorId: string | null;
  try {
    authorId = ownAuthorId(
      await api<unknown>('/api/v1/users/me', {
        method: 'GET',
        cache: 'no-store',
        expectedStatus: 200,
      }),
    );
  } catch {
    return {
      error:
        'We could not confirm your publishing identity. Your draft is still here; no post was attempted.',
    };
  }
  if (authorId !== draftOwner)
    return {
      error:
        'Your publishing identity changed or could not be confirmed. No post was attempted; your draft is still here.',
    };
  if (poll) {
    try {
      const cap = pollOptionsLimit(
        await api<unknown>('/api/v1/meta/config', {
          anonymous: true,
          expectedStatus: 200,
          cache: 'no-store',
        }),
      );
      if (!cap || poll.options.length > cap)
        return { error: 'We could not confirm this poll option limit. Your draft is still here.' };
    } catch {
      return { error: 'We could not confirm this poll option limit. Your draft is still here.' };
    }
  }
  const mediaError = await verifyReadyMedia(media);
  if (mediaError) return { error: mediaError };

  let expected: ExpectedPost;
  if (identity === 'page') {
    expected = {
      body,
      audience,
      authorPageId,
      mediaIds,
      ...(poll ? { poll } : {}),
      ...(privacy ? { privacy } : {}),
      ...(placeName ? { placeName } : {}),
    };
  } else {
    expected = {
      body,
      audience,
      authorId,
      mediaIds,
      ...(scheduledFor ? { scheduledFor } : {}),
      ...(poll ? { poll } : {}),
      ...(privacy ? { privacy } : {}),
      ...(placeName ? { placeName } : {}),
    };
  }

  let created: unknown;
  try {
    created = await api<unknown>('/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body:
        identity === 'page'
          ? // A page post is always PUBLIC and the server refuses anything else rather than reconciling it,
            // so the audience is not sent at all here. Sending the composer's selected audience would turn
            // "post as my page" into a validation error whenever the selector happened to be on Followers.
            {
              ...(body ? { body } : {}),
              authorPageId,
              ...(mediaIds.length ? { mediaAssetIds: mediaIds } : {}),
              ...(poll ? { poll } : {}),
              ...(privacy ?? {}),
              ...(placeName ? { location: { name: placeName } } : {}),
            }
          : {
              ...(body ? { body } : {}),
              audience,
              ...(mediaIds.length ? { mediaAssetIds: mediaIds } : {}),
              ...(poll ? { poll } : {}),
              ...(privacy ?? {}),
              ...(placeName ? { location: { name: placeName } } : {}),
              ...(scheduledFor ? { scheduledFor } : {}),
            },
    });
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status === 408 ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300)
    ) {
      return { error: POST_UNCONFIRMED, unconfirmed: true };
    }
    // Plain `FORBIDDEN` on a scheduled create is the scheduling permission; any other 403 (a posting
    // restriction, say) carries its own sentence, which is the more useful one.
    if (scheduledFor && error.isForbidden && error.code === 'FORBIDDEN') {
      return { error: SCHEDULE_FORBIDDEN, scheduleError: SCHEDULE_FORBIDDEN };
    }
    const scheduleError = error.fieldErrors.find(
      (detail) => detail.field === 'scheduledFor',
    )?.message;
    return { error: error.readable, scheduleError };
  }

  const receipt = checkedPostReceipt(created, expected);
  if (!receipt) return { error: POST_UNCONFIRMED, unconfirmed: true };

  // Deliver the exact acknowledgement before refreshing any server-rendered list. A Flight
  // revalidation can interrupt receipt rendering after a committed write. The composer offers
  // explicit refresh/view links, and both lists read fresh on the next navigation.
  return receipt;
}

export interface DeleteState {
  error?: string;
  deletedId?: string;
  check?: true;
}
type DeleteTarget = { postId: string; pageId?: string };
function validTarget(target: DeleteTarget): boolean {
  return Boolean(
    target && isUuid(target.postId) && (target.pageId === undefined || isUuid(target.pageId)),
  );
}
async function verifyDeleteTarget(
  target: DeleteTarget,
): Promise<'available' | 'unavailable' | 'unconfirmed'> {
  if (!validTarget(target)) return 'unconfirmed';
  const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
  try {
    const userId = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!userId) return 'unconfirmed';
    const raw = await api<unknown>(`/api/v1/posts/${target.postId}`, read);
    if (!raw || typeof raw !== 'object') return 'unconfirmed';
    const post = raw as Record<string, unknown>;
    if (
      post.id !== target.postId ||
      post.isOwn !== true ||
      post.state !== 'PUBLISHED' ||
      post.pendingApproval !== false ||
      post.archivedAt != null
    )
      return 'unconfirmed';
    if (target.pageId) {
      if (
        post.authorId != null ||
        !post.authorPage ||
        typeof post.authorPage !== 'object' ||
        (post.authorPage as Record<string, unknown>).pageId !== target.pageId
      )
        return 'unconfirmed';
    } else if (post.authorId !== userId || post.authorPage != null) return 'unconfirmed';
    return 'available';
  } catch (error) {
    return error instanceof ApiError && error.status === 404 ? 'unavailable' : 'unconfirmed';
  }
}
export async function readDeletePost(
  target: DeleteTarget,
): Promise<'available' | 'unavailable' | 'unconfirmed'> {
  return verifyDeleteTarget(target);
}
export async function deletePost(target: DeleteTarget): Promise<DeleteState> {
  if (!validTarget(target)) return { error: 'Nothing to delete.' };
  const verified = await verifyDeleteTarget(target);
  if (verified !== 'available')
    return {
      error:
        'We could not confirm this as your published post. No deletion was attempted. Check the current state.',
      check: true,
    };
  try {
    await api<void>(`/api/v1/posts/${target.postId}`, { method: 'DELETE', expectedStatus: 204 });
    return { deletedId: target.postId };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    )
      return { error: error.readable };
    return {
      error: 'Deletion could not be confirmed. Check the current post before trying again.',
      check: true,
    };
  }
}
