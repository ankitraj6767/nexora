'use server';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import type { EventView, Page, PostView } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';
import { discussionStanding } from './discussion-config';
import { isEventViewerId } from '@/lib/event-list-position';
import {
  DISCUSSION_LIMIT,
  confirmedDiscussionPost,
  discussionCursor,
  discussionText,
  exactDiscussionPage,
  type DiscussionViewer,
} from '@/lib/event-discussion-receipt';
const read = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
const SCOPE = { ok: false, code: 'DISCUSSION_SCOPE_CHANGED' } as const;
const UNKNOWN = { ok: false, code: 'DISCUSSION_WRITE_UNCONFIRMED' } as const;
function failure(error: unknown): ActionResult {
  return error instanceof ApiError
    ? { ok: false, error: error.fieldMessage('body') ?? error.message, code: error.code }
    : { ok: false };
}
function writeFailure(error: unknown): ActionResult {
  if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return SCOPE;
  return error instanceof ApiError && [400, 422, 429].includes(error.status)
    ? failure(error)
    : UNKNOWN;
}
async function matchingViewer(eventId: string, viewer: DiscussionViewer) {
  if (!isEventViewerId(eventId)) return false;
  if (viewer !== null) return verifyCurrentPostOwner(eventId, viewer);
  try {
    return (await getViewer()).kind === 'anonymous';
  } catch {
    return false;
  }
}
async function discussionPage(eventId: string, viewer: DiscussionViewer, cursor?: string) {
  const query = new URLSearchParams({ limit: String(DISCUSSION_LIMIT) });
  if (cursor !== undefined) query.set('cursor', cursor);
  const result = await api<Page<PostView>>(
    `/api/v1/events/${eventId}/discussion?${query.toString()}`,
    { ...read, anonymous: viewer === null },
  );
  return exactDiscussionPage(result, viewer, cursor);
}
export async function loadDiscussionPage(
  eventId: string,
  cursor: string,
  viewer: DiscussionViewer,
): Promise<ActionResult & { page?: Page<PostView> }> {
  if (!discussionCursor(cursor) || !(await matchingViewer(eventId, viewer))) return SCOPE;
  try {
    const page = await discussionPage(eventId, viewer, cursor);
    return page ? { ok: true, page } : { ok: false, code: 'DISCUSSION_READ_UNAVAILABLE' };
  } catch (error) {
    return error instanceof ApiError && [401, 403, 404].includes(error.status)
      ? SCOPE
      : failure(error);
  }
}
async function currentEvent(eventId: string, viewerId: string) {
  if (!isEventViewerId(viewerId) || !(await matchingViewer(eventId, viewerId))) return null;
  try {
    const event = await api<EventView>(`/api/v1/events/${eventId}`, read);
    return event?.id === eventId &&
      typeof event.canManage === 'boolean' &&
      typeof event.viewerInvited === 'boolean'
      ? event
      : null;
  } catch {
    return null;
  }
}
export async function postToDiscussion(
  eventId: string,
  body: string,
  viewerId: string,
): Promise<ActionResult & { post?: PostView }> {
  const text = discussionText(body);
  if (!text) return { ok: false, code: 'INVALID' };
  const event = await currentEvent(eventId, viewerId);
  if (!event || !['manage', 'post'].includes(discussionStanding(event))) return SCOPE;
  try {
    const post = await api<PostView>(`/api/v1/events/${eventId}/discussion`, {
      method: 'POST',
      body: { body: text },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    return confirmedDiscussionPost(post, viewerId, body) ? { ok: true, post } : UNKNOWN;
  } catch (error) {
    return writeFailure(error);
  }
}
/** Read the exact selected originating page, never search unrelated pages or a generic post. */
async function currentSelectedEntry(
  eventId: string,
  postId: string,
  viewerId: string,
  cursor?: string,
) {
  if (!isEventViewerId(postId) || (cursor !== undefined && !discussionCursor(cursor))) return null;
  try {
    const page = await discussionPage(eventId, viewerId, cursor);
    return (
      page?.items.find(
        (post) =>
          post.id === postId &&
          post.state === 'PUBLISHED' &&
          post.pendingApproval === false &&
          post.archivedAt == null,
      ) ?? null
    );
  } catch {
    return null;
  }
}
export async function removeDiscussionEntry(
  eventId: string,
  postId: string,
  viewerId: string,
  cursor?: string,
): Promise<ActionResult> {
  const event = await currentEvent(eventId, viewerId);
  if (!event?.canManage || !(await currentSelectedEntry(eventId, postId, viewerId, cursor)))
    return SCOPE;
  try {
    await api<void>(`/api/v1/events/${eventId}/discussion/${postId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    return writeFailure(error);
  }
}
export async function deleteOwnDiscussionEntry(
  eventId: string,
  postId: string,
  viewerId: string,
  cursor?: string,
): Promise<ActionResult> {
  if (!(await currentEvent(eventId, viewerId))) return SCOPE;
  const post = await currentSelectedEntry(eventId, postId, viewerId, cursor);
  if (!post || !post.isOwn || post.authorId !== viewerId || post.authorPage != null) return SCOPE;
  try {
    await api<void>(`/api/v1/posts/${postId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    return writeFailure(error);
  }
}
