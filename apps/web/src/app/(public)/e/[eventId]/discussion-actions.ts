'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import type { Page, PostView } from '@/lib/types';
import type { ActionResult } from '@/app/(app)/actions';
import { DISCUSSION_PAGE_SIZE } from './discussion-config';

/**
 * The event discussion thread: `GET/POST /api/v1/events/{eventId}/discussion` and the host's
 * `DELETE /api/v1/events/{eventId}/discussion/{postId}`. An author removes their own entry through the ordinary
 * `DELETE /api/v1/posts/{postId}`; comments, reactions and reports on an entry use the ordinary post routes.
 *
 * Results, never throws, for the reason every action file here gives: an uncaught throw in a Server Action
 * renders the error boundary, which would turn "you have no stake in this event" into a full-page crash.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The server's own message when it sent one; otherwise no text at all, so the component shows its localised
 * fallback rather than an English sentence from here.
 */
function failure(error: unknown): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.fieldMessage('body') ?? error.message, code: error.code };
  }
  return { ok: false };
}

/**
 * The next page of the thread, by the server's opaque cursor. Anonymous when the reader is signed out — a public
 * event's thread opens without an account, and sending a stale token would 401 instead.
 */
export async function loadDiscussionPage(
  eventId: string,
  cursor: string,
): Promise<ActionResult & { page?: Page<PostView> }> {
  if (!UUID.test(eventId)) {
    return { ok: false, code: 'INVALID' };
  }
  const viewer = await getViewer();
  try {
    const page = await api<Page<PostView>>(
      `/api/v1/events/${eventId}/discussion?limit=${DISCUSSION_PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`,
      { anonymous: viewer.kind !== 'signed-in' },
    );
    return { ok: true, page };
  } catch (error) {
    return failure(error);
  }
}

export async function postToDiscussion(
  eventId: string,
  body: string,
): Promise<ActionResult & { post?: PostView }> {
  const text = body.trim();
  if (!UUID.test(eventId) || text === '') {
    return { ok: false, code: 'INVALID' };
  }
  try {
    const post = await api<PostView>(`/api/v1/events/${eventId}/discussion`, {
      method: 'POST',
      body: { body: text },
    });
    revalidatePath(`/e/${eventId}`);
    return { ok: true, post };
  } catch (error) {
    return failure(error);
  }
}

/** A host or co-host removing somebody's entry. The server refuses anybody else with a 403. */
export async function removeDiscussionEntry(
  eventId: string,
  postId: string,
): Promise<ActionResult> {
  if (!UUID.test(eventId) || !UUID.test(postId)) {
    return { ok: false, code: 'INVALID' };
  }
  try {
    await api<void>(`/api/v1/events/${eventId}/discussion/${postId}`, { method: 'DELETE' });
    revalidatePath(`/e/${eventId}`);
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

/** The author deleting their own entry — the ordinary post delete. */
export async function deleteOwnDiscussionEntry(
  eventId: string,
  postId: string,
): Promise<ActionResult> {
  if (!UUID.test(eventId) || !UUID.test(postId)) {
    return { ok: false, code: 'INVALID' };
  }
  try {
    await api<void>(`/api/v1/posts/${postId}`, { method: 'DELETE' });
    revalidatePath(`/e/${eventId}`);
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
