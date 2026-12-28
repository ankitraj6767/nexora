'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { confirmedPostEditReceipt, type PostEditScope } from '@/lib/post-edit-receipt';
import { confirmedArchiveReceipt } from '@/lib/post-lifecycle-receipt';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import { hydratePeople, personName } from '@/lib/people';
import { conversationTitle, isIncomingRequest } from '@/lib/conversations';
import { absoluteUrl } from '@/lib/seo';
import type {
  ConversationView,
  EditPostRequest,
  Page,
  PollView,
  PostView,
  ProfileView,
  ReactionActor,
  ReactionState,
} from '@/lib/types';
import type { ActionResult } from '../(app)/actions';
import {
  sendMessage,
  checkSentMessage,
  retryKeyedMessage,
  readKeyedMessageReplay,
} from '../(app)/messages/messaging-actions';
import { getT } from '@/i18n/server';
import { exactPoll, pollDefinition, validBallot } from './poll-receipt';
import {
  canonicalQuote,
  exactReshareReceipt,
  requestedShareAudience,
  shareId,
  shareProfileHandle,
  shareTargetOriginal,
  type ReshareReceipt,
} from './post-reshare-receipt';

/**
 * Post interactions shared by the feed card and the post page: reactions, who reacted, reposts, quotes and
 * sending a post to a conversation.
 *
 * Results, not throws, for the reason every action file here gives: an uncaught throw in a Server Action
 * renders the error boundary and turns a rate-limit message into a full-page crash.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REACTION_KEY = /^[A-Z_]{1,24}$/;

/** Exact own target-bound reaction receipt. No automatic replay or optimistic count inference. */
export async function setReaction(
  postId: string,
  reactionType: string | null,
  expectedViewerId: string,
): Promise<ActionResult & { state?: ReactionState }> {
  if (
    typeof postId !== 'string' ||
    !UUID.test(postId) ||
    !UUID.test(expectedViewerId) ||
    (reactionType !== null &&
      (typeof reactionType !== 'string' || !REACTION_KEY.test(reactionType)))
  )
    return { ok: false, code: 'VALIDATION_FAILED' };
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (me?.userId !== expectedViewerId) return { ok: false, code: 'POST_REACTION_SCOPE_CHANGED' };
  } catch {
    return { ok: false, code: 'POST_REACTION_SCOPE_CHANGED' };
  }
  try {
    const state = await api<ReactionState>(`/api/v1/reactions/POST/${postId}`, {
      method: reactionType === null ? 'DELETE' : 'PUT',
      ...(reactionType !== null ? { body: { reactionType } } : {}),
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (
      !state ||
      !Number.isSafeInteger(state.total) ||
      state.total < 0 ||
      !state.breakdown ||
      typeof state.breakdown !== 'object' ||
      Array.isArray(state.breakdown) ||
      Object.values(state.breakdown).some((n) => !Number.isSafeInteger(n) || n <= 0) ||
      Object.values(state.breakdown).reduce((sum, n) => sum + n, 0) !== state.total ||
      (state.ownReaction ?? null) !== reactionType ||
      (reactionType !== null &&
        (!Number.isSafeInteger(state.breakdown[reactionType]) ||
          (state.breakdown[reactionType] ?? 0) < 1))
    ) {
      return { ok: false, code: 'POST_REACTION_UNCONFIRMED' };
    }
    // The confirmed widget updates locally; avoid competing feed Flight revalidation.
    return {
      ok: true,
      state: {
        total: state.total,
        breakdown: state.breakdown,
        ...(reactionType !== null ? { ownReaction: reactionType } : {}),
      },
    };
  } catch (error) {
    return error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
      ? failure(error, (await getT())('post.errors.reactionFailed'))
      : { ok: false, code: 'POST_REACTION_UNCONFIRMED' };
  }
}

export interface ReactorRow {
  userId: string;
  handle: string;
  name: string;
}

const ACTORS_PAGE_SIZE = 30;
const CURSOR = /^[A-Za-z0-9_\-.=]{1,1024}$/;

/**
 * One page of who reacted, for one type or for all of them — `GET /reactions/POST/{id}/actors/page`.
 *
 * The page carries ids only; they are hydrated through `/users/summaries`, which drops anybody the viewer may
 * not see. So `hidden` — the count of ids on this page that did not come back — is reported rather than the
 * gap being papered over: a list of four under a tab saying six is otherwise a bug report.
 *
 * The first page (no cursor) also carries the per-type breakdown for the dialog's tabs and the server's
 * `totalCount` for this tab; later pages carry neither, because neither changes by paging.
 */
export async function reactionActors(
  postId: string,
  type: string | null,
  cursor?: string | null,
): Promise<
  ActionResult & {
    people?: ReactorRow[];
    hidden?: number;
    nextCursor?: string | null;
    totalCount?: number | null;
    breakdown?: Record<string, number>;
  }
> {
  if (
    !UUID.test(postId) ||
    (type !== null && !REACTION_KEY.test(type)) ||
    (cursor != null && !CURSOR.test(cursor))
  ) {
    return { ok: false, error: (await getT())('post.reactionsLoadError') };
  }
  const query = new URLSearchParams({ limit: String(ACTORS_PAGE_SIZE) });
  if (type) {
    query.set('type', type);
  }
  if (cursor) {
    query.set('cursor', cursor);
  }
  try {
    const [page, state] = await Promise.all([
      api<Page<ReactionActor>>(`/api/v1/reactions/POST/${postId}/actors/page?${query.toString()}`),
      cursor ? Promise.resolve(null) : api<ReactionState>(`/api/v1/reactions/POST/${postId}`),
    ]);
    const ids = page.items.map((item) => item.userId);
    const people = await hydratePeople(ids);
    const rows = ids
      .map((id) => people.get(id))
      .filter((person) => person !== undefined)
      .map((person) => ({
        userId: person.userId,
        handle: person.handle,
        name: personName(person),
      }));
    return {
      ok: true,
      people: rows,
      hidden: ids.length - rows.length,
      nextCursor: page.nextCursor ?? null,
      totalCount: page.totalCount ?? null,
      ...(state ? { breakdown: state.breakdown ?? {} } : {}),
    };
  } catch (error) {
    return failure(error, (await getT())('post.reactionsLoadError'));
  }
}

/** Exact own profile review destination, not a guessed handle or an anonymous fallback. */
export async function readOwnReshareProfile(
  expectedViewerId: string,
): Promise<{ viewerId: string; handle: string } | null> {
  if (!shareId(expectedViewerId)) return null;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    return me?.userId === expectedViewerId && shareProfileHandle(me.handle)
      ? { viewerId: me.userId, handle: me.handle }
      : null;
  } catch {
    return null;
  }
}

/** Repost/quote exact current owner, selected post, requested body, native201 association.
 *  A plain repost may return an existing row; a quote is a new post. Never repeat an uncertain write.
 */
export async function sharePost(
  postId: string,
  options: { body?: string; audience?: string; originalId?: string },
  expectedViewerId: string,
): Promise<ActionResult & { share?: ReshareReceipt }> {
  if (
    !shareId(postId) ||
    !shareId(expectedViewerId) ||
    !options ||
    !shareId(options.originalId) ||
    !requestedShareAudience(options.audience) ||
    (options.body !== undefined && typeof options.body !== 'string')
  )
    return { ok: false, code: 'RESHARE_SCOPE_CHANGED' };
  const body = options.body === undefined ? undefined : canonicalQuote(options.body);
  if (body !== undefined && (!body || Array.from(body).length > 5000))
    return { ok: false, code: 'RESHARE_SCOPE_CHANGED' };
  const audience = options.audience,
    kind = body === undefined ? 'REPOST' : 'QUOTE',
    originalId = options.originalId;
  const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
  try {
    const me = await api<ProfileView>('/api/v1/users/me', scope);
    if (me?.userId !== expectedViewerId) return { ok: false, code: 'RESHARE_SCOPE_CHANGED' };
    const target = await api<PostView>(`/api/v1/posts/${postId}`, scope);
    if (shareTargetOriginal(target, postId, kind) !== originalId)
      return { ok: false, code: 'RESHARE_SCOPE_CHANGED' };
  } catch {
    return { ok: false, code: 'RESHARE_SCOPE_CHANGED' };
  }
  try {
    const value = await api<unknown>(`/api/v1/posts/${postId}/share`, {
      method: 'POST',
      body: { audience, ...(body === undefined ? {} : { body }) },
      ...scope,
      expectedStatus: 201,
    });
    const share = exactReshareReceipt(value, {
      viewerId: expectedViewerId,
      postId,
      originalId,
      audience,
      body,
    });
    if (!share) return { ok: false, code: 'RESHARE_UNCONFIRMED' };
    const me = await api<ProfileView>('/api/v1/users/me', scope);
    return me?.userId === expectedViewerId
      ? { ok: true, share }
      : { ok: false, code: 'RESHARE_UNCONFIRMED' };
  } catch {
    return { ok: false, code: 'RESHARE_UNCONFIRMED' };
  }
}

export interface ShareTarget {
  id: string;
  title: string;
}

/**
 * Conversations the viewer can send a post into: the newest twenty, minus incoming requests (replying into a
 * stranger's request would accept it implicitly, which is a decision the requests screen exists to make).
 */
export async function shareTargets(
  postId: string,
): Promise<ActionResult & { targets?: ShareTarget[]; viewerId?: string; postLink?: string }> {
  if (!UUID.test(postId)) return { ok: false, code: 'VALIDATION_FAILED' };
  try {
    const [conversations, me] = await Promise.all([
      api<ConversationView[]>('/api/v1/conversations?limit=20'),
      api<ProfileView>('/api/v1/users/me'),
    ]);
    const viewerId = me.userId ?? '';
    if (!UUID.test(viewerId)) return { ok: false, code: 'DRAFT_SCOPE_UNAVAILABLE' };
    return {
      ok: true,
      viewerId,
      postLink: absoluteUrl(`/p/${postId}`),
      targets: conversations
        .filter((conversation) => !isIncomingRequest(conversation))
        .map((conversation) => ({
          id: conversation.id,
          title: conversationTitle(conversation, viewerId),
        })),
    };
  } catch (error) {
    return failure(error, (await getT())('post.conversationsLoadError'));
  }
}

/**
 * Sends a post's link into a conversation, with an optional note, through the ordinary send path.
 *
 * The link rather than an embedded copy: the recipient then reads the post through the post's own gate, so a
 * FRIENDS post sent to somebody who is not a friend shows them "not available" instead of the text. Sending
 * the body itself would launder the audience.
 */
/** Freeze the canonical link before the first send. A changed deployment origin is not the same payload. */
function exactShareText(
  postId: string,
  conversationId: string,
  expectedLink: string,
  note?: string,
): string | null {
  if (
    !UUID.test(postId) ||
    !UUID.test(conversationId) ||
    expectedLink !== absoluteUrl(`/p/${postId}`)
  )
    return null;
  return note?.trim() ? `${note.trim()}\n${expectedLink}` : expectedLink;
}
export async function sendPostToConversation(
  postId: string,
  conversationId: string,
  expectedViewerId: string,
  clientId: string,
  expectedLink: string,
  note?: string,
): Promise<ActionResult> {
  const text = exactShareText(postId, conversationId, expectedLink, note);
  if (text === null) return { ok: false, code: 'VALIDATION_FAILED' };
  const result = await sendMessage(conversationId, text, { expectedViewerId, clientId });
  return result.ok ? { ok: true } : { ok: false, error: result.error, code: result.code };
}
export async function checkPostToConversation(
  postId: string,
  conversationId: string,
  expectedViewerId: string,
  clientId: string,
  expectedLink: string,
): Promise<ActionResult & { replayAvailable?: boolean }> {
  const text = exactShareText(postId, conversationId, expectedLink);
  if (text === null)
    return { ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED', replayAvailable: false };
  const result = await checkSentMessage(conversationId, text, { expectedViewerId, clientId });
  return result.ok
    ? { ok: true }
    : {
        ok: false,
        code: result.code,
        replayAvailable: await readKeyedMessageReplay(expectedViewerId),
      };
}
export async function retryPostToConversation(
  postId: string,
  conversationId: string,
  expectedViewerId: string,
  clientId: string,
  expectedLink: string,
): Promise<ActionResult> {
  const text = exactShareText(postId, conversationId, expectedLink);
  if (text === null) return { ok: false, code: 'MESSAGE_REPLAY_UNAVAILABLE' };
  const result = await retryKeyedMessage(conversationId, text, { expectedViewerId, clientId });
  return result.ok ? { ok: true } : { ok: false, error: result.error, code: result.code };
}

// ------------------------------------------------------------------ polls

/** The full ballot is explicit. Never replay an ambiguous write, even a desired-set PUT. */
export async function votePoll(
  postId: string,
  pollId: string,
  optionIds: string[],
  expectedViewerId: string,
): Promise<ActionResult & { poll?: PollView }> {
  return mutatePoll(postId, pollId, optionIds, expectedViewerId, false);
}

export async function withdrawPollVote(
  postId: string,
  pollId: string,
  expectedViewerId: string,
): Promise<ActionResult & { poll?: PollView }> {
  return mutatePoll(postId, pollId, [], expectedViewerId, true);
}

async function mutatePoll(
  postId: string,
  pollId: string,
  ids: string[],
  expectedViewerId: string,
  withdraw: boolean,
): Promise<ActionResult & { poll?: PollView }> {
  if (
    !UUID.test(postId) ||
    !UUID.test(pollId) ||
    !UUID.test(expectedViewerId) ||
    !validBallot(ids, withdraw) ||
    (withdraw && ids.length !== 0)
  ) {
    return { ok: false, code: 'VALIDATION_FAILED' };
  }
  const readScope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
  let definition: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', readScope);
    if (me?.userId !== expectedViewerId) return { ok: false, code: 'POLL_SCOPE_CHANGED' };
    const post = await api<PostView>(`/api/v1/posts/${postId}`, readScope);
    const poll = exactPoll(post?.poll, pollId);
    if (post?.id !== postId || !poll) return { ok: false, code: 'POLL_SCOPE_CHANGED' };
    if (poll.closed) return { ok: false, code: 'POLL_CLOSED' };
    definition = pollDefinition(poll);
    if (
      !poll.canVote ||
      ids.some((id) => !poll.options.some((o) => o.id === id)) ||
      (!poll.multipleChoice && ids.length > 1)
    )
      return { ok: false, code: 'POLL_SCOPE_CHANGED' };
  } catch {
    return { ok: false, code: 'POLL_SCOPE_CHANGED' };
  }
  try {
    const value = await api<unknown>(`/api/v1/posts/${postId}/polls/${pollId}/vote`, {
      method: withdraw ? 'DELETE' : 'PUT',
      ...(!withdraw ? { body: { optionIds: ids } } : {}),
      ...readScope,
    });
    const poll = exactPoll(value, pollId, ids);
    if (!poll || pollDefinition(poll) !== definition)
      return { ok: false, code: 'POLL_UNCONFIRMED' };
    const me = await api<ProfileView>('/api/v1/users/me', readScope);
    return me?.userId === expectedViewerId
      ? { ok: true, poll }
      : { ok: false, code: 'POLL_UNCONFIRMED' };
  } catch (error) {
    if (error instanceof ApiError && error.status === 410 && error.code === 'POLL_CLOSED')
      return { ok: false, code: 'POLL_CLOSED' };
    return { ok: false, code: 'POLL_UNCONFIRMED' };
  }
}

// ------------------------------------------------------------------ editing

const FEELING_KEY = /^[A-Z_]{1,40}$/;

/**
 * Edits the viewer's own post — `PATCH /posts/{postId}`.
 *
 * Only the fields the author changed are sent: a missing field is left alone by the server, and it requires at
 * least one change. The edit window (24 hours by default) is the server's; when it has passed the server's own
 * message is returned verbatim so the dialog can say so, rather than this guessing from the clock.
 */
export async function editPost(
  postId: string,
  change: EditPostRequest,
  expectedViewerId: string,
  expectedState: PostEditScope['state'],
  previousEditedAt?: string,
  expectedPageId?: string,
): Promise<ActionResult & { post?: PostView }> {
  if (
    typeof postId !== 'string' ||
    !UUID.test(postId) ||
    typeof expectedViewerId !== 'string' ||
    !UUID.test(expectedViewerId) ||
    (expectedPageId !== undefined &&
      (typeof expectedPageId !== 'string' || !UUID.test(expectedPageId))) ||
    !['PUBLISHED', 'SCHEDULED', 'PENDING_APPROVAL'].includes(expectedState)
  ) {
    return { ok: false, error: (await getT())('post.errors.editFailed') };
  }
  if (!change || typeof change !== 'object')
    return { ok: false, error: (await getT())('post.errors.editFailed') };
  const body: EditPostRequest = {};
  if (change.body !== undefined) {
    if (typeof change.body !== 'string')
      return { ok: false, error: (await getT())('post.errors.editFailed') };
    const trimmed = change.body.trim();
    if (trimmed === '') {
      return { ok: false, error: (await getT())('post.errors.editEmpty') };
    }
    if (Array.from(trimmed).length > 5000) {
      return { ok: false, error: (await getT())('post.errors.tooLong') };
    }
    body.body = trimmed;
  }
  if (change.clearLocation === true) {
    if (change.location !== undefined)
      return { ok: false, error: (await getT())('post.errors.editFailed') };
    body.clearLocation = true;
  } else if (change.location !== undefined) {
    const name = typeof change.location?.name === 'string' ? change.location.name.trim() : '';
    if (!name || Array.from(name).length > 160)
      return { ok: false, error: (await getT())('post.errors.editFailed') };
    body.location = { name };
  }
  if (change.clearFeeling === true) {
    if (change.feeling !== undefined)
      return { ok: false, error: (await getT())('post.errors.editFailed') };
    body.clearFeeling = true;
  } else if (change.feeling !== undefined) {
    if (typeof change.feeling !== 'string' || !FEELING_KEY.test(change.feeling))
      return { ok: false, error: (await getT())('post.errors.editFailed') };
    body.feeling = change.feeling;
  }
  if (Object.keys(body).length === 0) {
    return { ok: false, error: (await getT())('post.errors.noChange'), code: 'NO_CHANGE' };
  }
  const unknown = { ok: false, code: 'POST_EDIT_UNCONFIRMED' };
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (me?.userId !== expectedViewerId) return { ok: false, code: 'POST_EDIT_SCOPE_CHANGED' };
  } catch {
    return { ok: false, code: 'POST_EDIT_SCOPE_CHANGED' };
  }
  const scope: PostEditScope = {
    postId,
    viewerId: expectedViewerId,
    authorPageId: expectedPageId,
    state: expectedState,
    previousEditedAt,
  };
  try {
    const post = await api<PostView>(`/api/v1/posts/${postId}`, {
      method: 'PATCH',
      body,
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (!confirmedPostEditReceipt(post, scope, body)) return unknown;
    // Return the committed edit independently of an action Flight tree. PostOwnerActions
    // accepts the receipt before its one explicit router.refresh(); embedding another route
    // patch here races that read. The post/feed use no-store API reads, and the refresh
    // invalidates the client router cache before subsequent navigation.
    return { ok: true, post };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 404, 408, 409].includes(error.status)
    )
      return failure(error, (await getT())('post.errors.editFailed'));
    return unknown;
  }
}

// ------------------------------------------------------------------ scheduled posts

/**
 * Moves a scheduled post — `PATCH /posts/{id}/schedule`. The same bounds as scheduling (at least five minutes
 * ahead, at most 90 days) are the server's, and its message is returned when refused.
 */
export async function reschedulePost(
  postId: string,
  scheduledFor: string,
): Promise<ActionResult & { post?: PostView }> {
  const when = new Date(scheduledFor);
  if (!UUID.test(postId) || Number.isNaN(when.getTime())) {
    return { ok: false, error: (await getT())('post.errors.chooseWhen') };
  }
  try {
    const post = await api<PostView>(`/api/v1/posts/${postId}/schedule`, {
      method: 'PATCH',
      body: { scheduledFor: when.toISOString() },
    });
    revalidatePath('/scheduled');
    return { ok: true, post };
  } catch (error) {
    return failure(error, (await getT())('post.errors.rescheduleFailed'));
  }
}

/** Publishes a scheduled post now — `POST /posts/{id}/publish-now`. Its `createdAt` becomes now. */
export async function publishScheduledNow(
  postId: string,
): Promise<ActionResult & { post?: PostView }> {
  if (!UUID.test(postId)) {
    return { ok: false, error: (await getT())('post.errors.publishFailed') };
  }
  try {
    const post = await api<PostView>(`/api/v1/posts/${postId}/publish-now`, { method: 'POST' });
    revalidatePath('/scheduled');
    revalidatePath('/feed');
    return { ok: true, post };
  } catch (error) {
    return failure(error, (await getT())('post.errors.publishFailed'));
  }
}

/** Cancels only a still-scheduled post. Do not fall back to deleting an ordinary post. */
export type ScheduledCancelResult = ActionResult & { checkStatus?: true };

export async function deleteScheduledPost(postId: string): Promise<ScheduledCancelResult> {
  if (!UUID.test(postId)) {
    return { ok: false, error: (await getT())('post.errors.deleteFailed') };
  }
  try {
    await api<void>(`/api/v1/posts/${postId}/schedule`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
    });
    revalidatePath('/scheduled');
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { ok: false, error: (await getT())('scheduled.noLongerScheduled'), checkStatus: true };
    }
    if (
      !(error instanceof ApiError) ||
      error.status === 408 ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300)
    ) {
      return { ok: false, error: (await getT())('scheduled.cancelUnconfirmed'), checkStatus: true };
    }
    return failure(error, (await getT())('post.errors.deleteFailed'));
  }
}

// ------------------------------------------------------------------ archive

/**
 * Archives or restores the viewer's own post — `PUT` / `DELETE /posts/{postId}/archive`. Archiving hides it from
 * everybody else without deleting it; the server answers 404 for somebody else's post. Idempotent both ways.
 */
export async function setPostArchived(
  postId: string,
  archived: boolean,
  viewerId: string,
  expectedPageId?: string,
): Promise<ActionResult & { post?: PostView }> {
  if (
    typeof archived !== 'boolean' ||
    (expectedPageId !== undefined &&
      (typeof expectedPageId !== 'string' || !UUID.test(expectedPageId))) ||
    !(await verifyCurrentPostOwner(postId, viewerId))
  )
    return { ok: false, code: 'POST_LIFECYCLE_SCOPE_CHANGED' };
  const unknown = { ok: false, code: 'POST_LIFECYCLE_UNCONFIRMED' };
  try {
    const post = await api<PostView>(`/api/v1/posts/${postId}/archive`, {
      method: archived ? 'PUT' : 'DELETE',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    return confirmedArchiveReceipt(post, postId, viewerId, archived, expectedPageId)
      ? { ok: true, post }
      : unknown;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 404, 408, 409].includes(error.status)
    )
      return failure(error, (await getT())('post.errors.archiveFailed'));
    return unknown;
  }
}

/** One page of the viewer's own archive, most recently archived first — `GET /posts/archived`. */
export async function archivedPosts(
  cursor?: string | null,
): Promise<ActionResult & { page?: Page<PostView> }> {
  const params = new URLSearchParams({ limit: '20' });
  if (cursor) {
    params.set('cursor', cursor);
  }
  try {
    const page = await api<Page<PostView>>(`/api/v1/posts/archived?${params.toString()}`);
    return { ok: true, page };
  } catch (error) {
    return failure(error, (await getT())('archive.loadError'));
  }
}
