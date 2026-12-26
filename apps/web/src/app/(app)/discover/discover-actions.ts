'use server';

import { api, ApiError } from '@/lib/api';
import type { RecommendationDomain } from '@/lib/types';
import type { ActionResult } from '../actions';
import type { OwnListScope } from '../settings/own-list-scope';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';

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
  if (domain === 'PEOPLE' || domain === 'CREATORS' || domain === 'COMMUNITIES') return personReview;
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
  if (domain === 'PEOPLE' || domain === 'CREATORS' || domain === 'COMMUNITIES') return personReview;
  try {
    await api<void>(`/api/v1/recommendations/${domain}/${candidateId}/dismiss`, { method: 'POST' });
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not hide that suggestion.');
  }
}

const personReview = { ok: false, code: 'SUGGESTION_REVIEW' } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type PersonDomain = 'PEOPLE' | 'CREATORS';
function personDomain(value: unknown): value is PersonDomain {
  return value === 'PEOPLE' || value === 'CREATORS';
}
function targetValid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
async function own(owner: OwnListScope): Promise<boolean> {
  try {
    return (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok;
  } catch {
    return false;
  }
}
async function exactJson(path: string, method: 'GET' | 'POST' = 'GET'): Promise<unknown> {
  let whole = false;
  const result = await api<unknown>(path, {
    method,
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders(headers) {
      const media = headers.get('content-type');
      whole =
        !headers.has('content-range') &&
        media !== null &&
        !media.includes(',') &&
        media.split(';')[0]?.trim().toLowerCase() === 'application/json';
    },
  });
  if (!whole) throw new Error('Suggestion receipt unavailable');
  return result;
}
type OwnFollow = { following: boolean; pending: boolean };
function relationship(value: unknown): OwnFollow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  return typeof r.following === 'boolean' &&
    typeof r.followPending === 'boolean' &&
    !(r.following && r.followPending)
    ? { following: r.following, pending: r.followPending }
    : null;
}
function followReceipt(value: unknown): OwnFollow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  return typeof r.following === 'boolean' &&
    typeof r.pending === 'boolean' &&
    r.following !== r.pending
    ? { following: r.following, pending: r.pending }
    : null;
}
async function readRelationship(targetId: string): Promise<OwnFollow | null> {
  return relationship(await exactJson(`/api/v1/graph/relationship/${targetId}`));
}
/** One native domain dismissal is the authority. Backend owns sibling suppression;
 * do not infer success from absence on a bounded recommendation list. */
export async function dismissPerson(
  owner: OwnListScope,
  domain: RecommendationDomain,
  candidateId: string,
): Promise<ActionResult> {
  if (!personDomain(domain) || !targetValid(candidateId) || !(await own(owner)))
    return personReview;
  try {
    await api<void>(`/api/v1/recommendations/${domain}/${candidateId}/dismiss`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return (await own(owner)) ? { ok: true } : personReview;
  } catch {
    return personReview;
  }
}

/**
 * "Not interested" on a recommended post.
 *
 * The feed's own negative-signal route (`POST /feed/signals/NOT_INTERESTED`, `feedKind: DISCOVER`), because that
 * is the signal both recommended-post surfaces read: the author is left out of recommended posts and Discover for
 * 90 days, and demoted on Home. No revalidation, for the first reason above — the confirmation must stay on screen.
 * No English fallback either: the card supplies a localised one when the server sent no message.
 */
export async function notInterestedInPost(
  owner: OwnListScope,
  postId: string,
): Promise<ActionResult> {
  if (!targetValid(postId) || !(await own(owner))) return personReview;
  try {
    await api<void>('/api/v1/feed/signals/NOT_INTERESTED', {
      method: 'POST',
      body: { postId, feedKind: 'DISCOVER' },
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    // The native authority resolves the post and author; an empty bounded feed is
    // never proof of a negative signal, and uncertain results are not replayed.
    return (await own(owner)) ? { ok: true } : personReview;
  } catch {
    return personReview;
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
  owner: OwnListScope,
  domain: RecommendationDomain,
  targetId: string,
): Promise<ActionResult & { pending?: boolean; changed?: boolean }> {
  if (!personDomain(domain) || !targetValid(targetId) || !(await own(owner))) return personReview;
  try {
    const before = await readRelationship(targetId);
    if (!before || !(await own(owner))) return personReview;
    // A refreshed recommendation may still describe a pending or existing edge.
    // Return its exact current state without re-sending or inventing a new event.
    if (before.following || before.pending)
      return { ok: true, pending: before.pending, changed: false };
    const receipt = followReceipt(await exactJson(`/api/v1/graph/follows/${targetId}`, 'POST'));
    if (!receipt || !(await own(owner))) return personReview;
    const saved = await readRelationship(targetId);
    if (
      saved?.following !== receipt.following ||
      saved.pending !== receipt.pending ||
      !(await own(owner))
    )
      return personReview;
    // Optional acceptance bookkeeping is not the authority for the confirmed follow.
    // A bookkeeping failure cannot make a real stored edge untrue.
    await api<void>(`/api/v1/recommendations/${domain}/${targetId}/accept`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    }).catch(() => undefined);
    if (!(await own(owner))) return personReview;
    return { ok: true, pending: receipt.pending, changed: true };
  } catch {
    return personReview;
  }
}

/** Recommendation membership uses the same native JOINED/REQUESTED contract as the
 * community page, with the additional rendered account/session and current readback.
 * It never bypasses the community's own visibility, ban or approval policy. */
type SuggestedMembership = 'JOINED' | 'REQUESTED';
type CommunityStanding = SuggestedMembership | 'JOINABLE';
function communityStanding(value: unknown, id: string): CommunityStanding | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.id !== id ||
    row.canRead !== true ||
    row.viewerBanned !== false ||
    row.quarantined !== false ||
    typeof row.viewerRequestPending !== 'boolean'
  )
    return null;
  if (row.viewerRole === 'MEMBER' || row.viewerRole === 'MODERATOR' || row.viewerRole === 'OWNER')
    return row.viewerRequestPending === false ? 'JOINED' : null;
  if (row.viewerRole != null) return null;
  return row.viewerRequestPending ? 'REQUESTED' : 'JOINABLE';
}
async function readSuggestedMembership(id: string): Promise<CommunityStanding | null> {
  return communityStanding(await exactJson(`/api/v1/communities/${id}`), id);
}
function joinReceipt(value: unknown, id: string): SuggestedMembership | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.state === 'JOINED' &&
    row.requestId == null &&
    communityStanding(row.community, id) === 'JOINED'
  )
    return 'JOINED';
  if (row.state === 'REQUESTED' && targetValid(row.requestId) && row.community == null)
    return 'REQUESTED';
  return null;
}
export async function joinSuggestedCommunity(
  owner: OwnListScope,
  communityId: string,
): Promise<ActionResult & { state?: SuggestedMembership; changed?: boolean }> {
  if (!targetValid(communityId) || !(await own(owner))) return personReview;
  try {
    const before = await readSuggestedMembership(communityId);
    if (!before || !(await own(owner))) return personReview;
    if (before !== 'JOINABLE') return { ok: true, state: before, changed: false };
    const state = joinReceipt(
      await exactJson(`/api/v1/communities/${communityId}/join`, 'POST'),
      communityId,
    );
    if (!state || !(await own(owner))) return personReview;
    const saved = await readSuggestedMembership(communityId);
    if (saved !== state || !(await own(owner))) return personReview;
    await api<void>(`/api/v1/recommendations/COMMUNITIES/${communityId}/accept`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    }).catch(() => undefined);
    if (!(await own(owner))) return personReview;
    return { ok: true, state, changed: true };
  } catch {
    return personReview;
  }
}
export async function dismissSuggestedCommunity(
  owner: OwnListScope,
  communityId: string,
): Promise<ActionResult> {
  if (!targetValid(communityId) || !(await own(owner))) return personReview;
  try {
    await api<void>(`/api/v1/recommendations/COMMUNITIES/${communityId}/dismiss`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return (await own(owner)) ? { ok: true } : personReview;
  } catch {
    return personReview;
  }
}
