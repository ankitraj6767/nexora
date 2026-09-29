'use server';

import { api, ApiError } from '@/lib/api';
import type { RecommendationDomain } from '@/lib/types';
import type { ActionResult } from '../actions';

/**
 * Recommendation feedback.
 *
 * <h2>The path takes the enum name, not the URL spelling</h2>
 * `/api/v1/recommendations/short-videos` reads; `/api/v1/recommendations/SHORT_VIDEOS/{id}/dismiss` writes. The
 * feedback route binds `{domain}` to the Java enum, so the hyphenated form is a **400**, not a 404 — a client that
 * reused the read path's spelling would lose every dismissal while appearing to work. That is why these actions
 * take a typed `RecommendationDomain` and never a string built from a URL.
 *
 * <h2>Neither call carries a body</h2>
 * `candidateId` is a path variable. There is a `FeedbackRequest` record in the controller and no handler uses it,
 * so sending `{candidateId}` as a body does nothing at all.
 *
 * <h2>Neither action revalidates `/discover`, and that is a departure worth explaining</h2>
 * Every other mutation in this app calls `revalidatePath`. These two deliberately do not, for two reasons that
 * both point the same way.
 *
 * The cheap reason: it makes the confirmation unobservable. `revalidatePath` re-renders the server component and
 * patches the client tree, and since a dismissal removes the candidate from the live set *immediately*
 * server-side, the row is gone from the new render — which unmounts the very component that was about to say
 * "Hidden." So the user gets a row that silently vanishes, and no acknowledgement that their "not interested"
 * landed. `PostCard`'s hide control has the same latent problem through `feedSignal`; it is simply not asserted
 * anywhere.
 *
 * The expensive reason: `RecommendationService.forDomain` regenerates a whole candidate set on a cache miss, and
 * a dismissal that empties a domain causes exactly that miss. So revalidating on every dismissal turns a single
 * suppression into a full regeneration — reading the graph, re-scoring, re-hydrating — to remove one row the
 * client can remove by itself. The suppression is already durable; it survives the next navigation without help.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/**
 * Records that the viewer acted on a suggestion.
 *
 * Client-reported rather than inferred from the follow itself, deliberately: a follow has many origins, and
 * attributing every one to the recommender would make the accept rate meaningless. So this is called *alongside*
 * the follow, not instead of it — and if it fails the follow still stands, which is why the caller treats a
 * failure here as non-fatal.
 */
export async function acceptSuggestion(
  domain: RecommendationDomain,
  candidateId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/recommendations/${domain}/${candidateId}/accept`, { method: 'POST' });
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not record that.');
  }
}

/**
 * Not interested.
 *
 * The suppression is the point, and it is stronger than hiding a card: the server removes the candidate from the
 * live set immediately *and* excludes it from future generations, so it does not return on the next refresh. That
 * is what makes the control worth offering — a dismissal that only hid one card is the most common complaint about
 * recommendation surfaces.
 */
export async function dismissSuggestion(
  domain: RecommendationDomain,
  candidateId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/recommendations/${domain}/${candidateId}/dismiss`, { method: 'POST' });
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not hide that suggestion.');
  }
}

/**
 * Dismisses an account, in every domain that can suggest an account.
 *
 * <h2>Why one click has to be two calls</h2>
 * Suppression is scoped per domain server-side — `findDismissed(viewerId, domain, …)` — which is right when the
 * domains are genuinely different questions. But `PEOPLE` and `CREATORS` **share one generator today**, so the
 * same account appears in both lists, and this screen puts both lists on one page. Dismissing under `PEOPLE`
 * alone therefore suppressed the row in one section and left it in the other, one heading further down.
 *
 * That is not a subtle inconsistency, it is the exact complaint the suppression exists to prevent: a "not
 * interested" that brings the same suggestion straight back. A browser test caught it — the row was gone from
 * People and present under Creators after a reload — which no API assertion could have, because the server did
 * precisely what it promises for each call it received.
 *
 * The fix belongs here rather than on the server. The server is right to keep the domains separate; the client is
 * the only thing that knows both are on one screen, and "not interested in this person" is plainly
 * domain-independent from the person clicking it.
 *
 * <h2>A partial failure still counts as a dismissal</h2>
 * The two calls are independent, and the user's intent is served as long as one lands. Reporting failure because
 * the second of two suppressions did not stick would put the row back on screen for something they successfully
 * asked for — so this fails only when both fail, and says so.
 */
export async function dismissPerson(candidateId: string): Promise<ActionResult> {
  const outcomes = await Promise.all([
    dismissSuggestion('PEOPLE', candidateId),
    dismissSuggestion('CREATORS', candidateId),
  ]);

  const succeeded = outcomes.filter((outcome) => outcome.ok);
  if (succeeded.length > 0) {
    return { ok: true };
  }
  return outcomes[0];
}

/**
 * "Not interested" on a recommended post.
 *
 * The feed's own negative-signal route (`POST /feed/signals/NOT_INTERESTED`, `feedKind: DISCOVER`), because that
 * is the signal both recommended-post surfaces read: the author is left out of recommended posts and Discover for
 * 90 days, and demoted on Home. No revalidation, for the first reason above — the confirmation must stay on screen.
 * No English fallback either: the card supplies a localised one when the server sent no message.
 */
export async function notInterestedInPost(postId: string): Promise<ActionResult> {
  try {
    await api<void>('/api/v1/feed/signals/NOT_INTERESTED', {
      method: 'POST',
      body: { postId, feedKind: 'DISCOVER' },
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false };
  }
}

/**
 * Follows somebody from a suggestion card, without revalidating.
 *
 * The same reasoning as the two actions above, and newly load-bearing: the recommender now drops anybody the viewer
 * already follows at read time, so a revalidating follow re-rendered the page without the card and unmounted the
 * "Following" confirmation the instant it was earned. The follow is durable; the feed and the profile pick it up on
 * their next render, which in this app is every navigation (nothing personalised is cached).
 */
export async function followFromSuggestion(
  targetId: string,
): Promise<ActionResult & { pending?: boolean }> {
  try {
    const response = await api<{ pending?: boolean }>(`/api/v1/graph/follows/${targetId}`, {
      method: 'POST',
    });
    return { ok: true, pending: response.pending };
  } catch (error) {
    return failure(error, 'We could not follow that account.');
  }
}
