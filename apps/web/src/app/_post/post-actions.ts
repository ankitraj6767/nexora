'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { hydratePeople, personName } from '@/lib/people';
import { conversationTitle, isIncomingRequest } from '@/lib/conversations';
import { absoluteUrl } from '@/lib/seo';
import type { Audience, ConversationView, PostView, ProfileView, ReactionState } from '@/lib/types';
import type { ActionResult } from '../(app)/actions';
import { sendMessage } from '../(app)/messages/messaging-actions';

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

/**
 * Sets, changes or removes the viewer's reaction. `null` removes it.
 *
 * `PUT` is idempotent server-side, and switching type does not change the total — which is what lets the
 * client be optimistic here and reconcile with the returned state rather than guess.
 */
export async function setReaction(
  postId: string,
  reactionType: string | null,
): Promise<ActionResult & { state?: ReactionState }> {
  if (!UUID.test(postId) || (reactionType !== null && !REACTION_KEY.test(reactionType))) {
    return { ok: false, error: 'That did not register. Try again.' };
  }
  try {
    const state =
      reactionType === null
        ? await api<ReactionState>(`/api/v1/reactions/POST/${postId}`, { method: 'DELETE' })
        : await api<ReactionState>(`/api/v1/reactions/POST/${postId}`, {
            method: 'PUT',
            body: { reactionType },
          });
    revalidatePath('/feed');
    return { ok: true, state };
  } catch (error) {
    return failure(error, 'That did not register. Try again.');
  }
}

export interface ReactorRow {
  userId: string;
  handle: string;
  name: string;
}

/**
 * Who reacted, for one type or for all of them, plus the per-type breakdown for the dialog's tabs.
 *
 * The actors endpoint returns ids only; they are hydrated through `/users/summaries`, which drops anybody the
 * viewer may not see. So `hidden` — the count of ids that did not come back — is reported rather than the
 * gap being papered over: a list of four under a tab saying six is otherwise a bug report.
 */
export async function reactionActors(
  postId: string,
  type: string | null,
): Promise<
  ActionResult & { people?: ReactorRow[]; hidden?: number; breakdown?: Record<string, number> }
> {
  if (!UUID.test(postId) || (type !== null && !REACTION_KEY.test(type))) {
    return { ok: false, error: 'We could not load who reacted.' };
  }
  try {
    const [ids, state] = await Promise.all([
      api<string[]>(
        `/api/v1/reactions/POST/${postId}/actors${type ? `?type=${encodeURIComponent(type)}` : ''}`,
      ),
      api<ReactionState>(`/api/v1/reactions/POST/${postId}`),
    ]);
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
      breakdown: state.breakdown ?? {},
    };
  } catch (error) {
    return failure(error, 'We could not load who reacted.');
  }
}

const AUDIENCES: Audience[] = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'];

/**
 * Reposts (no body) or quotes (with a body) a post — `POST /posts/{id}/share`.
 *
 * The server enforces `allowReshare` and the original's audience; the client hides the controls when
 * `allowReshare` is false, but this still reports the server's refusal verbatim if it comes.
 */
export async function sharePost(
  postId: string,
  options: { body?: string; audience?: string },
): Promise<ActionResult & { post?: PostView }> {
  if (!UUID.test(postId)) {
    return { ok: false, error: 'We could not share that.' };
  }
  const body = options.body?.trim();
  if (body !== undefined && Array.from(body).length > 5000) {
    return { ok: false, error: 'That is longer than a post can be.' };
  }
  const audience = AUDIENCES.find((candidate) => candidate === options.audience) ?? 'FOLLOWERS';
  try {
    const post = await api<PostView>(`/api/v1/posts/${postId}/share`, {
      method: 'POST',
      body: { audience, ...(body ? { body } : {}) },
    });
    revalidatePath('/feed');
    return { ok: true, post };
  } catch (error) {
    return failure(error, 'We could not share that.');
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
export async function shareTargets(): Promise<ActionResult & { targets?: ShareTarget[] }> {
  try {
    const [conversations, me] = await Promise.all([
      api<ConversationView[]>('/api/v1/conversations?limit=20'),
      api<ProfileView>('/api/v1/users/me'),
    ]);
    const viewerId = me.userId ?? '';
    return {
      ok: true,
      targets: conversations
        .filter((conversation) => !isIncomingRequest(conversation))
        .map((conversation) => ({
          id: conversation.id,
          title: conversationTitle(conversation, viewerId),
        })),
    };
  } catch (error) {
    return failure(error, 'We could not load your conversations.');
  }
}

/**
 * Sends a post's link into a conversation, with an optional note, through the ordinary send path.
 *
 * The link rather than an embedded copy: the recipient then reads the post through the post's own gate, so a
 * FRIENDS post sent to somebody who is not a friend shows them "not available" instead of the text. Sending
 * the body itself would launder the audience.
 */
export async function sendPostToConversation(
  postId: string,
  conversationId: string,
  note?: string,
): Promise<ActionResult> {
  if (!UUID.test(postId) || !UUID.test(conversationId)) {
    return { ok: false, error: 'We could not send that.' };
  }
  const link = absoluteUrl(`/p/${postId}`);
  const text = note?.trim() ? `${note.trim()}\n${link}` : link;
  const result = await sendMessage(conversationId, text, {
    clientId: crypto.randomUUID(),
  });
  return result.ok ? { ok: true } : { ok: false, error: result.error, code: result.code };
}
