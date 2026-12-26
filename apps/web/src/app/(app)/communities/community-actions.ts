'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { communityPostReceipt } from '@/lib/community-post-receipt';
import {
  exactRules,
  sameRules,
  ruleDraft,
  exactRuleReceipt,
  MAX_COMMUNITY_RULES,
  type RuleScope,
  type RuleDraft,
} from '@/lib/community-rule-receipt';
import {
  communitySettingsBase,
  communitySettingsBody,
  exactCommunitySettingsOwner,
  exactCommunitySettingsReceipt,
  sameCommunitySettings,
  type CommunitySettingsScope,
  type CommunitySettingsPatch,
  type CommunitySettingsBase,
} from '@/lib/community-settings-receipt';
import {
  communityCreateBody,
  exactCommunityCreateReceipt,
  type CommunityCreateDraft,
} from '@/lib/community-create-receipt';
import type {
  CommunityAnnouncementView,
  CommunityMemberView,
  Page,
  CommunityRuleView,
  CommunityView,
  InviteCreated,
  JoinOutcome,
  PostView,
  ProfileView,
} from '@/lib/types';
import type { ActionResult } from '../actions';

/**
 * Community mutations.
 *
 * Same contract as the rest of this app: a result object, never a throw, because an uncaught throw in a Server
 * Action renders Next's error boundary — turning "this community reviews join requests" into a full-page crash.
 *
 * <h2>Denials here are shaped by visibility, and that is not uniform</h2>
 * Unlike `messaging`, where every refusal is a 404, this module deliberately uses both:
 *
 *   - `PRIVATE` → **404** for a non-member, identical to a slug that was never registered. Guessing the slug of
 *     a private support group must be indistinguishable from guessing one that does not exist.
 *   - `RESTRICTED` → **403** on contents. The community, its description and its rules are public on purpose, so
 *     an honest refusal is better; a 404 would make its own join button undiscoverable.
 *   - member-but-not-moderator → **403**, never 404: they already know the community exists.
 *
 * So a caller that collapses these into one message is discarding information the server went to some trouble to
 * shape. Each action below surfaces the server's own message, which is written for exactly this purpose.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/**
 * Refreshes the surfaces a community change can affect.
 *
 * Keyed by slug because that is what the page routes on, while every write API is keyed by id — so both are
 * passed. Discovery is revalidated too: member counts order it, so joining a community changes its position.
 */
function refresh(slug?: string) {
  revalidatePath('/communities');
  if (slug) {
    revalidatePath(`/c/${slug}`);
  }
}

// ------------------------------------------------------------------ membership

/**
 * Joins a community, or files a request to.
 *
 * <h2>The response says which happened, and the client must not guess</h2>
 * One endpoint, two outcomes, decided server-side by `approvalRequired`. The setting can change between
 * rendering the button and pressing it, so the server decides and `state` reports it. Returning it unchanged is
 * the whole job of this action — a caller that inferred "requested" from `approvalRequired` would eventually
 * tell somebody they were waiting when they were already in.
 */
export async function joinCommunity(
  communityId: string,
  expectedViewerId: string,
  message?: string,
): Promise<ActionResult & { state?: 'JOINED' | 'REQUESTED' }> {
  if (!communityUuid(communityId) || (message !== undefined && typeof message !== 'string'))
    return { ok: false, code: 'VALIDATION_FAILED' };
  const scope = await communityViewer(expectedViewerId);
  if (scope) return scope;
  try {
    const result = await api<JoinOutcome>(`/api/v1/communities/${communityId}/join`, {
      method: 'POST',
      ...(message?.trim() ? { body: { message: message.trim() } } : {}),
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (
      result?.state === 'JOINED' &&
      result.community?.id === communityId &&
      ['MEMBER', 'MODERATOR', 'OWNER'].includes(result.community.viewerRole ?? '') &&
      result.community.canRead === true &&
      result.community.viewerRequestPending === false &&
      result.community.viewerBanned === false &&
      result.requestId == null
    ) {
      return { ok: true, state: 'JOINED' };
    }
    if (
      result?.state === 'REQUESTED' &&
      communityUuid(result.requestId) &&
      result.community == null
    ) {
      return { ok: true, state: 'REQUESTED' };
    }
    return DECISION_UNCONFIRMED;
  } catch (error) {
    return communityDecisionFailure(error, 'We could not join that community.');
  }
}

/** A confirmed own leave is exactly 204. The owner must transfer or close first. */
export async function leaveCommunity(
  communityId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!communityUuid(communityId)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scope = await communityViewer(expectedViewerId);
  if (scope) return scope;
  try {
    await api<void>(`/api/v1/communities/${communityId}/leave`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { ok: true };
  } catch (error) {
    return communityDecisionFailure(error, 'We could not leave that community.');
  }
}

/** Withdraws the caller's own pending join request. Keyed by request id, not community id. */
export async function withdrawJoinRequest(
  requestId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!communityUuid(requestId)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scope = await communityViewer(expectedViewerId);
  if (scope) return scope;
  try {
    await api<void>(`/api/v1/communities/join-requests/${requestId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { ok: true };
  } catch (error) {
    return communityDecisionFailure(error, 'We could not withdraw that request.');
  }
}

// ------------------------------------------------------------------ creation and settings

/**
 * Creates a community and navigates to it.
 *
 * The slug is validated server-side against `^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$` and **rejected rather than
 * repaired** — a silently corrected address is one somebody has already shared. So the field error comes back
 * for the form to render, and this action does not try to normalise anything first.
 */
export async function createCommunity(
  input: CommunityCreateDraft,
): Promise<
  | { ok: true; communityId: string; slug: string }
  | { ok: false; error?: string; unconfirmed?: boolean }
> {
  const body = communityCreateBody(input);
  if (!body) return { ok: false };
  if (await communityViewer(input.expectedViewerId)) return { ok: false, unconfirmed: true };
  try {
    const created = await api<CommunityView>('/api/v1/communities', {
      method: 'POST',
      body,
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!exactCommunityCreateReceipt(created, input.expectedViewerId, body))
      return { ok: false, unconfirmed: true };
    return { ok: true, communityId: created.id, slug: created.slug };
  } catch (error) {
    if (error instanceof ApiError && [400, 409, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return { ok: false, unconfirmed: true };
  }
}

/**
 * Updates settings. Owner only.
 *
 * <h2>Every field is "leave it alone" when absent; explicit blanks clear optional text</h2>
 * The backend normalizes explicitly empty or whitespace description/category to absent; omission leaves unchanged.
 *
 * The slug is deliberately not updatable — changing it would break every link anybody has shared, and the old
 * address would either 404 or become claimable by somebody else.
 */
export async function updateCommunity(
  scope: CommunitySettingsScope,
  changes: CommunitySettingsPatch,
): Promise<ActionResult & { settings?: CommunitySettingsBase; unconfirmed?: boolean }> {
  const body = communitySettingsBody(scope, changes);
  const unknown = { ok: false, unconfirmed: true } as const;
  if (!body) return { ok: false };
  if (await communityViewer(scope.viewerId)) return unknown;
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  try {
    const current = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, read);
    if (
      !exactCommunitySettingsOwner(current, scope) ||
      !sameCommunitySettings(communitySettingsBase(current), scope.base)
    )
      return unknown;
  } catch {
    return unknown;
  }
  try {
    const updated = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, {
      method: 'PATCH',
      body,
      ...read,
      noRetry: true,
    });
    if (!exactCommunitySettingsReceipt(updated, scope, body)) return unknown;
    // Return only the exact authorized editable fields. The caller owns the confirmed projection; no competing Flight.
    return { ok: true, settings: communitySettingsBase(updated) };
  } catch (error) {
    if (error instanceof ApiError && [400, 422].includes(error.status))
      return failure(error, 'We could not save those settings.');
    return unknown;
  }
}

/**
 * Closes the community. Owner only.
 *
 * A soft delete, and the slug is never released — reusing it would let somebody claim the address of a community
 * people already hold links to. Worth saying in the confirmation copy, because "delete" usually implies the name
 * becomes available again.
 */
export type CommunityCloseScope = { communityId: string; slug: string; viewerId: string };
export async function closeCommunity(
  scope: CommunityCloseScope,
  confirmation: string,
): Promise<ActionResult & { unconfirmed?: boolean }> {
  const unknown = { ok: false, unconfirmed: true } as const;
  if (
    !scope ||
    !communityUuid(scope.communityId) ||
    !communityUuid(scope.viewerId) ||
    typeof scope.slug !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(scope.slug)
  )
    return unknown;
  if (typeof confirmation !== 'string' || confirmation.trim() !== scope.slug)
    return { ok: false, error: 'Type the exact community address to confirm.' };
  if (await communityViewer(scope.viewerId)) return unknown;
  try {
    const current = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (
      current?.id !== scope.communityId ||
      current.slug !== scope.slug ||
      current.ownerId !== scope.viewerId ||
      current.viewerRole !== 'OWNER' ||
      current.viewerBanned !== false ||
      current.canRead !== true
    )
      return unknown;
  } catch {
    return unknown;
  }
  try {
    // Quarantine does not alter existing owner closure policy. The backend checks current owner in
    // the native transaction; only the exact 204 confirms closure, never a guessed missing body.
    await api<void>(`/api/v1/communities/${scope.communityId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && [400, 422].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}

/**
 * Hands the community to another member. Owner only.
 *
 * The outgoing owner is demoted to `MODERATOR`, not `MEMBER` — so the page they land on afterwards still shows
 * moderation tools, which is intended and worth not being surprised by. The heir must already be an active
 * member; a non-member comes back as a field error on `newOwnerId`.
 */
export type CommunityTransferScope = {
  communityId: string;
  slug: string;
  expectedViewerId: string;
  newOwnerId: string;
  targetHandle: string;
  targetRole: 'MEMBER' | 'MODERATOR';
  cursor?: string;
};
export async function transferOwnership(
  scope: CommunityTransferScope,
  confirmation: string,
): Promise<ActionResult & { unconfirmed?: boolean }> {
  const unknown = { ok: false, unconfirmed: true } as const;
  if (
    !scope ||
    !communityUuid(scope.communityId) ||
    !communityUuid(scope.expectedViewerId) ||
    !communityUuid(scope.newOwnerId) ||
    scope.expectedViewerId === scope.newOwnerId ||
    typeof scope.slug !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(scope.slug) ||
    typeof scope.targetHandle !== 'string' ||
    !scope.targetHandle.trim() ||
    !['MEMBER', 'MODERATOR'].includes(scope.targetRole) ||
    (scope.cursor !== undefined && (typeof scope.cursor !== 'string' || scope.cursor.length > 1024))
  )
    return unknown;
  if (typeof confirmation !== 'string' || confirmation.trim() !== `@${scope.targetHandle}`)
    return { ok: false, error: 'Type the member’s exact address to confirm.' };
  if (await communityViewer(scope.expectedViewerId)) return unknown;
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  try {
    const current = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, read);
    if (
      current?.id !== scope.communityId ||
      current.slug !== scope.slug ||
      current.ownerId !== scope.expectedViewerId ||
      current.viewerRole !== 'OWNER' ||
      current.canRead !== true ||
      current.viewerBanned !== false ||
      current.quarantined !== false
    )
      return unknown;
    // Recheck the exact authorized rendered roster page and typed handle; no guessed member ID or
    // previous owner authority. The backend authorizes the write; this preflight is not a version lock.
    const query = new URLSearchParams({ limit: '30' });
    if (scope.cursor) query.set('cursor', scope.cursor);
    const roster = await api<Page<CommunityMemberView>>(
      `/api/v1/communities/${scope.communityId}/members?${query}`,
      read,
    );
    if (!Array.isArray(roster?.items)) return unknown;
    const matches = roster.items.filter((member) => member?.userId === scope.newOwnerId);
    if (
      matches.length !== 1 ||
      matches[0]?.handle !== scope.targetHandle ||
      matches[0]?.role !== scope.targetRole
    )
      return unknown;
  } catch {
    return unknown;
  }
  try {
    const updated = await api<CommunityView>(`/api/v1/communities/${scope.communityId}/owner`, {
      method: 'POST',
      body: { newOwnerId: scope.newOwnerId },
      ...read,
      noRetry: true,
    });
    if (
      updated?.id !== scope.communityId ||
      updated.slug !== scope.slug ||
      updated.ownerId !== scope.newOwnerId ||
      updated.viewerRole !== 'MODERATOR' ||
      updated.canRead !== true ||
      updated.viewerBanned !== false ||
      updated.quarantined !== false
    )
      return unknown;
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && [400, 422].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}

// ------------------------------------------------------------------ rules

type RuleResult = ActionResult & { unconfirmed?: boolean; rule?: CommunityRuleView };
const RULE_UNKNOWN = { ok: false, unconfirmed: true } as const;
async function rulePreflight(scope: RuleScope): Promise<CommunityRuleView[] | null> {
  if (
    !scope ||
    !communityUuid(scope.communityId) ||
    !communityUuid(scope.viewerId) ||
    typeof scope.slug !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(scope.slug) ||
    !exactRules(scope.base) ||
    (await communityViewer(scope.viewerId))
  )
    return null;
  try {
    const current = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (
      current?.id !== scope.communityId ||
      current.slug !== scope.slug ||
      current.ownerId !== scope.viewerId ||
      current.viewerRole !== 'OWNER' ||
      current.viewerBanned !== false ||
      current.canRead !== true
    )
      return null;
    const list = exactRules(
      await api<CommunityRuleView[]>(`/api/v1/communities/${scope.communityId}/rules`, {
        expectedStatus: 200,
        rejectRedirect: true,
      }),
    );
    return list && sameRules(list, scope.base) ? list : null;
  } catch {
    return null;
  }
}
function ruleFailure(error: unknown): RuleResult {
  return error instanceof ApiError && [400, 422].includes(error.status)
    ? { ok: false, error: error.message }
    : RULE_UNKNOWN;
}
export async function addRule(scope: RuleScope, input: RuleDraft): Promise<RuleResult> {
  const draft = ruleDraft(input);
  if (!draft) return { ok: false, error: 'Give the rule a valid title and description.' };
  const current = await rulePreflight(scope);
  if (!current || current.length >= MAX_COMMUNITY_RULES) return RULE_UNKNOWN;
  try {
    const raw = await api<CommunityRuleView>(`/api/v1/communities/${scope.communityId}/rules`, {
      method: 'POST',
      body: draft,
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    const rule = exactRuleReceipt(current, raw, draft);
    return rule ? { ok: true, rule } : RULE_UNKNOWN;
  } catch (error) {
    return ruleFailure(error);
  }
}
export async function editRule(
  scope: RuleScope,
  ruleId: string,
  input: RuleDraft,
): Promise<RuleResult> {
  const draft = ruleDraft(input);
  if (!draft || !communityUuid(ruleId))
    return { ok: false, error: 'Give the rule a valid title and description.' };
  const current = await rulePreflight(scope),
    target = current?.find((rule) => rule.id === ruleId);
  if (!current || !target) return RULE_UNKNOWN;
  const body = {
    ...(draft.title !== target.title ? { title: draft.title } : {}),
    ...(draft.description !== (target.description ?? '') ? { description: draft.description } : {}),
  };
  if (!Object.keys(body).length) return { ok: false, error: 'There are no changes to save.' };
  try {
    const raw = await api<CommunityRuleView>(
      `/api/v1/communities/${scope.communityId}/rules/${ruleId}`,
      { method: 'PATCH', body, expectedStatus: 200, rejectRedirect: true, noRetry: true },
    );
    const rule = exactRuleReceipt(current, raw, draft, target);
    return rule ? { ok: true, rule } : RULE_UNKNOWN;
  } catch (error) {
    return ruleFailure(error);
  }
}
export async function removeRule(scope: RuleScope, ruleId: string): Promise<RuleResult> {
  if (!communityUuid(ruleId)) return RULE_UNKNOWN;
  const current = await rulePreflight(scope);
  if (!current?.some((rule) => rule.id === ruleId)) return RULE_UNKNOWN;
  try {
    await api<void>(`/api/v1/communities/${scope.communityId}/rules/${ruleId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    return ruleFailure(error);
  }
}

// ------------------------------------------------------------------ announcements

/**
 * Posts an announcement. Moderator or owner.
 *
 * Announcements are moderator notices kept apart from the community's posts (see `createCommunityPost` below), so
 * the important things stay findable. Capped at 20 per community server-side.
 */
export async function postAnnouncement(
  communityId: string,
  slug: string,
  body: string,
): Promise<ActionResult> {
  if (body.trim() === '') {
    return { ok: false, error: 'Write something first.' };
  }
  try {
    await api<CommunityAnnouncementView>(`/api/v1/communities/${communityId}/announcements`, {
      method: 'POST',
      // `pinnedUntil` is deliberately not sent. Omitting it pins the announcement until a moderator removes it,
      // which is the sensible default; offering a date picker without also filtering expired pins — which the
      // server does not do — would produce a control whose effect is invisible.
      body: { body: body.trim() },
    });
    refresh(slug);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not post that announcement.');
  }
}

export async function removeAnnouncement(
  communityId: string,
  slug: string,
  announcementId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/communities/${communityId}/announcements/${announcementId}`, {
      method: 'DELETE',
    });
    refresh(slug);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not remove that announcement.');
  }
}

// ------------------------------------------------------------------ moderation

export async function approveJoinRequest(
  communityId: string,
  requestId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/communities/${communityId}/join-requests/${requestId}/approve`, {
      method: 'POST',
    });
    // Acknowledge the write before the moderator reads the same authorized document.
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not approve that request.');
  }
}

/**
 * Denies a join request.
 *
 * The applicant is **not notified**, deliberately — a denial notification turns a quiet "no" into a prompt to
 * try again from another account. It is also not a permanent bar: re-applying is allowed, because a community's
 * answer can change and the alternative is a shadow ban nobody chose. The `reason` is a note for co-moderators
 * and is never shown to the subject.
 */
export async function denyJoinRequest(
  communityId: string,
  slug: string,
  requestId: string,
  reason?: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/communities/${communityId}/join-requests/${requestId}/deny`, {
      method: 'POST',
      ...(reason?.trim() ? { body: { reason: reason.trim() } } : {}),
    });
    refresh(slug);
    revalidatePath(`/c/${slug}/moderation`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not deny that request.');
  }
}

/**
 * Removes a member without banning them. Moderator or owner.
 *
 * A moderator cannot remove another moderator or the owner — the rank comparison is strict, so no role outranks
 * itself. Without that rule two moderators can remove each other and whoever taps first controls the community.
 * Removal is separate from banning so a community can clear out a mistaken member without permanently excluding
 * them; conflating the two makes every removal maximal.
 */
export async function removeMember(
  communityId: string,
  slug: string,
  memberId: string,
  reason?: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/communities/${communityId}/members/${memberId}`, {
      method: 'DELETE',
      ...(reason?.trim() ? { body: { reason: reason.trim() } } : {}),
    });
    refresh(slug);
    revalidatePath(`/c/${slug}/members`);
    revalidatePath(`/c/${slug}/moderation`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not remove that member.');
  }
}

/**
 * Promotes or demotes a member. Owner only.
 *
 * `OWNER` cannot be assigned here — the server refuses it with a field error pointing at ownership transfer,
 * because assigning it would produce two rows claiming ownership while the `owner_id` column named one of them,
 * which the owner gate then refuses for both.
 */
export async function assignRole(
  communityId: string,
  slug: string,
  memberId: string,
  role: 'MEMBER' | 'MODERATOR',
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/communities/${communityId}/members/${memberId}/role`, {
      method: 'PUT',
      body: { role },
    });
    refresh(slug);
    revalidatePath(`/c/${slug}/members`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not change that role.');
  }
}

/**
 * Bans an account. Moderator or owner.
 *
 * Removes any current membership in the same transaction — a ban that left the membership intact would be a
 * label with no effect until the person happened to leave, and the moderator would reasonably believe they had
 * acted. Also withdraws any pending join request, so the queue stops offering a decision already made.
 *
 * No expiry is sent, so the ban is indefinite. That matches the server's own reasoning for not defaulting to
 * one: a time-boxed ban is usually the right reach, but defaulting to it would silently expire bans a moderator
 * meant to be permanent. A duration picker needs a surface that can explain the difference.
 */
export async function banMember(
  communityId: string,
  slug: string,
  userId: string,
  reason?: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/communities/${communityId}/bans`, {
      method: 'POST',
      body: {
        userId,
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      },
    });
    refresh(slug);
    revalidatePath(`/c/${slug}/members`);
    revalidatePath(`/c/${slug}/moderation`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not ban that account.');
  }
}

/**
 * Lifts a ban. Moderator or owner.
 *
 * Does **not** restore membership, and the confirmation copy says so: rejoining is the person's decision, and
 * re-admitting them silently would put somebody back into a community they may no longer want to be in — without
 * them ever being told the ban was lifted.
 */
export async function unbanMember(
  communityId: string,
  slug: string,
  userId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/communities/${communityId}/bans/${userId}`, { method: 'DELETE' });
    refresh(slug);
    revalidatePath(`/c/${slug}/moderation`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not lift that ban.');
  }
}

// ------------------------------------------------------------------ invitations

/**
 * Invites somebody to a community.
 *
 * <h2>Two refusals worth wording carefully</h2>
 * `GROUP_ADD_NOT_PERMITTED` means the invitee's own `WHO_CAN_MESSAGE` setting declines unsolicited contact from
 * the caller. The gate is the messaging one rather than the group-add one on purpose — an invitation is strictly
 * less intrusive than a direct message, and gating on `WHO_CAN_ADD_TO_GROUP` (which defaults to `FRIENDS`) made
 * the feature dead by default for every account on the platform.
 *
 * A plain `FORBIDDEN` on an existing row means the invitee already **declined** an invitation to this community.
 * That is permanent and applies to everybody, because the uniqueness key is (community, invitee) and does not
 * include the inviter. It is the anti-nag rule, and it costs something real: a member cannot invite a person
 * another member already invited.
 */
const COMMUNITY_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function communityUuid(value: unknown): value is string {
  return typeof value === 'string' && COMMUNITY_UUID.test(value);
}
const INVITE_UNCONFIRMED = { ok: false, code: 'INVITE_UNCONFIRMED' } as const;
async function communityViewer(expectedViewerId: string): Promise<ActionResult | null> {
  if (!communityUuid(expectedViewerId)) return { ok: false, code: 'COMMUNITY_SCOPE_CHANGED' };
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    return me?.userId === expectedViewerId ? null : { ok: false, code: 'COMMUNITY_SCOPE_CHANGED' };
  } catch (error) {
    return {
      ok: false,
      code:
        error instanceof ApiError && [401, 403].includes(error.status)
          ? 'COMMUNITY_SCOPE_CHANGED'
          : 'COMMUNITY_SCOPE_UNAVAILABLE',
    };
  }
}
export async function inviteToCommunity(
  communityId: string,
  userId: string,
  expectedViewerId: string,
): Promise<ActionResult & { inviteId?: string }> {
  if (!communityUuid(communityId) || !communityUuid(userId) || userId === expectedViewerId)
    return { ok: false, code: 'VALIDATION_FAILED' };
  const scope = await communityViewer(expectedViewerId);
  if (scope) return scope;
  try {
    const receipt = await api<InviteCreated>(`/api/v1/communities/${communityId}/invites`, {
      method: 'POST',
      body: { userId },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
    return communityUuid(receipt?.inviteId)
      ? { ok: true, inviteId: receipt.inviteId }
      : INVITE_UNCONFIRMED;
  } catch (error) {
    return error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 409
      ? failure(error, 'We could not send that invitation.')
      : INVITE_UNCONFIRMED;
  }
}

const DECISION_UNCONFIRMED = { ok: false, code: 'COMMUNITY_DECISION_UNCONFIRMED' } as const;
function communityDecisionFailure(error: unknown, fallback: string): ActionResult {
  return error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
    ? failure(error, fallback)
    : DECISION_UNCONFIRMED;
}
export async function acceptInvite(
  inviteId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!communityUuid(inviteId)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scope = await communityViewer(expectedViewerId);
  if (scope) return scope;
  try {
    await api<void>(`/api/v1/communities/invites/${inviteId}/accept`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    // Client reads the actual authorized community in a fresh document. Avoid a competing streamed refresh.
    return { ok: true };
  } catch (error) {
    return communityDecisionFailure(error, 'We could not accept that invitation.');
  }
}

/**
 * Declines an invitation.
 *
 * Silent to the inviter, and permanent for that community from anybody. Worth stating in the confirmation copy
 * for the same reason a declined message request is: this is not a "not now".
 */
export async function declineInvite(
  inviteId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!communityUuid(inviteId)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scope = await communityViewer(expectedViewerId);
  if (scope) return scope;
  try {
    await api<void>(`/api/v1/communities/invites/${inviteId}/decline`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { ok: true };
  } catch (error) {
    return communityDecisionFailure(error, 'We could not decline that invitation.');
  }
}

// ------------------------------------------------------------------ community posts

/**
 * Posts into a community.
 *
 * <h2>The outcome is not knowable from the community's settings</h2>
 * A community with `postApprovalRequired` holds the post for a moderator, and the response says which happened
 * via `pendingApproval` on the returned post. The setting can change between rendering the composer and
 * pressing the button, so this reports what the server actually did rather than what the page expected — the
 * same rule the join action follows for `JOINED` versus `REQUESTED`.
 *
 * <h2>Why there is no fan-out wait here</h2>
 * `createPost` in the feed actions polls until the outbox drain has materialised the post, because
 * `revalidatePath` fires once and a feed that revalidates before fan-out never shows the new post. A community
 * timeline is read directly from `posts_post` by community id rather than from materialised timeline rows, so
 * it is correct the moment the transaction commits and there is nothing to wait for. A held post is never
 * fanned out at all.
 */
export async function createCommunityPost(
  communityId: string,
  slug: string,
  body: string,
): Promise<
  ActionResult & { pendingApproval?: boolean; publishedPost?: PostView; unconfirmed?: boolean }
> {
  const trimmed = body.trim();
  if (trimmed === '') {
    return { ok: false, error: 'Write something first.' };
  }

  try {
    const post = await api<PostView | null>('/api/v1/posts', {
      method: 'POST',
      /*
       * No audience is sent, and the server supplies PUBLIC for a community post rather than the author's
       * follower-shaped default. "PUBLIC" here means "everyone who can see this community" — the container gates
       * it, so in a private community that is its members and nobody else.
       *
       * This used to be justified the other way round, as leaving the author's default in place so that posting
       * in a community could not widen it. That reasoning confused the default with the ceiling: the ceiling is a
       * standing rule the author set and it still applies, but a default of FOLLOWERS applied inside a community
       * produces a post the community cannot read, which is a silent no-op rather than a privacy win.
       */
      body: { body: trimmed, communityId },
    });
    const receipt = communityPostReceipt(post, communityId);
    if (!receipt) return { ok: false, unconfirmed: true };
    refresh(slug);
    return { ok: true, ...receipt };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500)
      return { ok: false, unconfirmed: true };
    return failure(error, 'We could not post that.');
  }
}

/**
 * Publishes a held post. Moderators and owners only.
 *
 * Idempotent server-side, so a double tap on a stale queue row does not fan the post out twice.
 * Acknowledge independently of a revalidated Flight tree; the caller then reads its authorized queue.
 */
export async function approveCommunityPost(
  communityId: string,
  _slug: string,
  postId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/posts/community/${communityId}/pending/${postId}/approve`, {
      method: 'POST',
    });
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not approve that post.');
  }
}

/**
 * Rejects a held post. Moderators and owners only.
 *
 * The author is not notified, matching a denied join request — a rejection notice is a prompt to repost. The
 * post leaves their pending list, which is how they find out.
 */
export async function rejectCommunityPost(
  communityId: string,
  slug: string,
  postId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/posts/community/${communityId}/pending/${postId}/reject`, {
      method: 'POST',
    });
    refresh(slug);
    revalidatePath(`/c/${slug}/moderation`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not reject that post.');
  }
}
