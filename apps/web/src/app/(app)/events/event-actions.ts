'use server';

import { api, ApiError } from '@/lib/api';
import { isConfirmedInviteRejection, isExactInviteReceipt } from '@/lib/event-invite-settlement';
import type { EventView, FriendView, ProfileView, RsvpStatus } from '@/lib/types';
import { exactEventRsvpReceipt } from '@/lib/event-rsvp-receipt';
import {
  currentEventManager,
  eventEditBody,
  exactEventEditReceipt,
  type EventEditScope,
  type EventEditPatch,
} from '@/lib/event-update-receipt';
import {
  eventCreateBody,
  exactEventCreateReceipt,
  type EventCreateDraft,
} from '@/lib/event-create-receipt';
import type { ActionResult } from '../actions';

/**
 * Event mutations.
 *
 * Same contract as the rest of this app: a result object, never a throw, because an uncaught throw in a Server
 * Action renders Next's error boundary — turning "that start time has already passed" into a full-page crash.
 *
 * <h2>Two different refusals, in one module, and collapsing them loses information</h2>
 * `events` is deliberately inconsistent about 403 versus 404, and each choice is defensible on its own:
 *
 *   - reading an event you are not the audience for is **404**, always. A private event's existence is the thing
 *     being withheld, so confirming it to somebody who guessed an id would defeat the visibility choice.
 *   - editing, cancelling or inviting from an event you *can* see but do not manage is **403**. You can plainly
 *     see it, so pretending it is absent would make you reload rather than understand.
 *   - the attendee roster is **404** to a non-manager who can see the event. That is the exception, and the
 *     reason is on the endpoint: the roster is not a resource whose existence is worth confirming, and a 403
 *     would tell a viewer there is a list of people to be seen.
 *
 * Every action here surfaces the server's own message, which is written for exactly this purpose.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

// ------------------------------------------------------------------ rsvp

/**
 * Records or changes the caller's answer.
 *
 * <h2>The view comes back and the caller must use it</h2>
 * Answering `GOING` is what discloses `onlineUrl` for an online event, and answering anything else withdraws it
 * again. So the response is returned rather than discarded: a caller that re-rendered from its previous copy
 * would show a join link the viewer has just given up, or hide one they have just earned.
 *
 * Idempotent server-side — answering the same way twice changes nothing and is not an error.
 */
export async function respondToEvent(
  eventId: string,
  status: RsvpStatus,
  expectedViewerId: string,
): Promise<ActionResult & { event?: EventView }> {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const unavailable = { ok: false, code: 'EVENT_RSVP_SCOPE_CHANGED' };
  const unknown = { ok: false, code: 'EVENT_RSVP_UNCONFIRMED' };
  if (
    typeof eventId !== 'string' ||
    !uuid.test(eventId) ||
    typeof expectedViewerId !== 'string' ||
    !uuid.test(expectedViewerId) ||
    !['GOING', 'INTERESTED', 'NOT_GOING'].includes(status)
  )
    return unavailable;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (me?.userId !== expectedViewerId) return unavailable;
  } catch {
    return unavailable;
  }
  try {
    const event = await api<EventView>(`/api/v1/events/${eventId}/rsvp`, {
      method: 'POST',
      body: { status },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!exactEventRsvpReceipt(event, eventId, status)) return unknown;
    // The detail widget has the exact current authorized receipt; avoid competing Flight
    // revalidation carrying a stale private joining link. Subsequent event reads are no-store.
    return { ok: true, event };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 404, 408, 409].includes(error.status)
    )
      return failure(error, 'We could not save your answer.');
    return unknown;
  }
}

// ------------------------------------------------------------------ creation

/**
 * Creates an event and navigates to it.
 *
 * <h2>Nothing is repaired before sending</h2>
 * The server refuses a start time in the past (beyond five minutes of clock tolerance), one more than two years
 * ahead, and an end before the start. All three are refused rather than clamped, and this action passes them
 * through unmodified — a silently corrected date is one somebody has already told people about.
 *
 * <h2>`timezone` is the client's, and sending it is the whole point</h2>
 * The server falls back to `UTC` when no zone arrives, and its own comment calls that "visibly wrong, which is
 * the property that gets it noticed". A browser knows its zone, so it sends it: an event created on a phone in
 * Berlin should not be labelled UTC. The host's stored account timezone would be worse — it is a preference that
 * goes stale when somebody moves.
 *
 * `communityId` is sent only with `COMMUNITY` visibility. The server refuses a community id paired with any
 * other visibility, and re-checks membership and bans, so the form's picker is a convenience, not the gate.
 */
export async function createEvent(
  input: EventCreateDraft,
): Promise<{ ok: true; eventId: string } | { ok: false; error?: string; unconfirmed?: boolean }> {
  const body = eventCreateBody(input);
  if (!body) return { ok: false };
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (me?.userId !== input.expectedViewerId) return { ok: false, unconfirmed: true };
  } catch {
    return { ok: false, unconfirmed: true };
  }
  try {
    const created = await api<EventView>('/api/v1/events', {
      method: 'POST',
      body,
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!exactEventCreateReceipt(created, input.expectedViewerId, body))
      return { ok: false, unconfirmed: true };
    // The new event route is opened natively by the confirmed caller; no partial Flight redirect.
    return { ok: true, eventId: created.id };
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return { ok: false, unconfirmed: true };
  }
}

// ------------------------------------------------------------------ host controls

/**
 * Cancels an event. Host or co-host.
 *
 * Not a delete, and the confirmation copy has to say so: the event stays readable with its reason, because the
 * people who said they were going need to find out and an event that vanishes tells them nothing. Unsent
 * reminders are dropped server-side — a reminder for a cancelled event is the worst notification in the product.
 *
 * The reason is required. A cancellation attendees cannot understand is one they will ask about individually.
 */
export async function cancelEvent(
  eventId: string,
  reason: string,
  expectedViewerId: string,
  expectedHostId: string,
): Promise<ActionResult & { unconfirmed?: boolean }> {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const unavailable = { ok: false, unconfirmed: true };
  if (typeof reason !== 'string' || reason.trim() === '' || Array.from(reason.trim()).length > 500)
    return { ok: false, error: 'Tell attendees why it is cancelled.' };
  if (
    ![eventId, expectedHostId, expectedViewerId].every(
      (id) => typeof id === 'string' && uuid.test(id),
    )
  )
    return unavailable;
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', read);
    if (me?.userId !== expectedViewerId) return unavailable;
    const current = await api<EventView>(`/api/v1/events/${eventId}`, read);
    if (
      current?.id !== eventId ||
      current.hostId !== expectedHostId ||
      current.canManage !== true ||
      current.state !== 'SCHEDULED'
    )
      return unavailable;
  } catch {
    return unavailable;
  }
  try {
    const cancelled = await api<EventView>(`/api/v1/events/${eventId}/cancel`, {
      method: 'POST',
      body: { reason: reason.trim() },
      ...read,
      noRetry: true,
    });
    if (
      cancelled?.id !== eventId ||
      cancelled.hostId !== expectedHostId ||
      cancelled.canManage !== true ||
      cancelled.state !== 'CANCELLED' ||
      cancelled.cancelReason !== reason.trim()
    )
      return unavailable;
    // The caller has the exact committed receipt and reloads the current document once.
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && [400, 422].includes(error.status))
      return failure(error, 'We could not cancel that event.');
    return unavailable;
  }
}

/**
 * Changes an event. Host or co-host.
 *
 * <h2>`relocate` is why the venue fields are a separate call from the rest</h2>
 * The server ignores every venue field unless `relocate` is true, and that flag exists because "clear the venue"
 * and "leave the venue alone" are both spelled with nulls and they are different instructions. So a caller that
 * sends a location without the flag gets a 200 and no change — which looks exactly like a save that worked.
 *
 * This action therefore takes `relocate` explicitly and never infers it. A form that edits the venue passes
 * true; one that edits only the title does not.
 */
export async function updateEvent(
  scope: EventEditScope,
  changes: EventEditPatch,
): Promise<ActionResult & { unconfirmed?: boolean }> {
  const unknown = { ok: false, unconfirmed: true };
  const body = eventEditBody(scope, changes);
  if (!body) return { ok: false };
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', read);
    if (me?.userId !== scope.expectedViewerId) return unknown;
    const current = await api<EventView>(`/api/v1/events/${scope.eventId}`, read);
    if (!currentEventManager(current, scope)) return unknown;
  } catch {
    return unknown;
  }
  try {
    const updated = await api<EventView>(`/api/v1/events/${scope.eventId}`, {
      method: 'PATCH',
      body,
      ...read,
      noRetry: true,
    });
    if (!exactEventEditReceipt(updated, scope, body)) return unknown;
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && [400, 422].includes(error.status))
      return failure(error, 'We could not save those changes.');
    return unknown;
  }
}

// ------------------------------------------------------------------ invitations

/**
 * Invites people. Host or co-host.
 *
 * <h2>A shorter list is the normal outcome, not a failure</h2>
 * Each invitee is gated on *their* `privacy.events.who_can_invite`, which defaults to friends-of-friends. Anybody
 * whose setting refuses this host is skipped, the request still returns 200, and the receipt reports how many.
 * So the native receipt is validated on the server and only aggregate counts reach the browser.
 *
 * What the caller must **not** do is name which setting refused, or which person. That would turn an invite form
 * into a probe for other people's privacy settings — which is also why the rate limit is spent per invitee,
 * before the check, so probing is not free either.
 */
export type EventInviteScope = {
  eventId: string;
  expectedHostId: string;
  expectedViewerId: string;
};
export async function inviteToEvent(
  scope: EventInviteScope,
  inviteeIds: string[],
): Promise<ActionResult & { receipt?: { sent: number; skipped: number }; unconfirmed?: true }> {
  const unknown = { ok: false, unconfirmed: true } as const;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (
    !scope ||
    ![scope.eventId, scope.expectedHostId, scope.expectedViewerId].every(
      (id) => typeof id === 'string' && uuid.test(id),
    )
  )
    return unknown;
  if (
    !Array.isArray(inviteeIds) ||
    inviteeIds.length === 0 ||
    inviteeIds.length > 50 ||
    new Set(inviteeIds).size !== inviteeIds.length ||
    inviteeIds.some(
      (id) => typeof id !== 'string' || !uuid.test(id) || id === scope.expectedViewerId,
    )
  ) {
    return { ok: false, error: 'Choose valid people to invite.' };
  }
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', read);
    if (me?.userId !== scope.expectedViewerId) return unknown;
    const event = await api<EventView>(`/api/v1/events/${scope.eventId}`, read);
    if (
      event?.id !== scope.eventId ||
      event.hostId !== scope.expectedHostId ||
      event.state !== 'SCHEDULED' ||
      event.canManage !== true
    )
      return unknown;
    // The web picker only offers the actor's current authorized friends. Do not send a guessed
    // or stale previously selectable ID through the broader native invite policy.
    const friends = await api<FriendView[]>(
      `/api/v1/graph/friends/${scope.expectedViewerId}?limit=200`,
      read,
    );
    if (
      !Array.isArray(friends) ||
      !inviteeIds.every((id) => friends.some((friend) => friend?.userId === id))
    )
      return unknown;
  } catch {
    return unknown;
  }
  try {
    const receipt = await api<unknown>(`/api/v1/events/${scope.eventId}/invites`, {
      method: 'POST',
      body: { inviteeIds },
      ...read,
      noRetry: true,
    });
    if (!isExactInviteReceipt(receipt, inviteeIds)) return unknown;
    // Exact native subset is validated here; the Web Flight receipt needs only aggregate counts.
    return { ok: true, receipt: { sent: receipt.invited.length, skipped: receipt.skipped } };
  } catch (error) {
    return error instanceof ApiError &&
      [400, 422].includes(error.status) &&
      isConfirmedInviteRejection(error.status, error.code)
      ? failure(error, 'We could not send those invitations.')
      : unknown;
  }
}

// ------------------------------------------------------------------ co-hosts

/**
 * Adds a co-host. **Host only**, not manager-only.
 *
 * A co-host who could appoint co-hosts could dilute the host's control over their own event, and the recovery
 * path is a support ticket — so the server refuses it with a 403 and this action does not pretend otherwise.
 *
 * The target must already be attending (`GOING` or `INTERESTED`), refused with a `userId`/`NOT_ATTENDING` field
 * error. Handing management of an event to somebody who has not said they are coming is handing it to somebody
 * who may not know they have it.
 */
export type CohostScope = {
  eventId: string;
  expectedHostId: string;
  expectedViewerId: string;
  userId: string;
};
type CohostReceipt =
  | { ok: true; cohost: boolean; authorityRetired?: true }
  | { ok: false; error?: string; unconfirmed?: true };
const cohostUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function exactCohostIds(event: EventView): boolean {
  return (
    Array.isArray(event.cohostIds) &&
    event.cohostIds.length <= 20 &&
    new Set(event.cohostIds).size === event.cohostIds.length &&
    event.cohostIds.every(
      (id) => typeof id === 'string' && cohostUuid.test(id) && id !== event.hostId,
    )
  );
}
async function changeCohost(scope: CohostScope, add: boolean): Promise<CohostReceipt> {
  const unknown = { ok: false, unconfirmed: true } as const;
  if (
    !scope ||
    ![scope.eventId, scope.expectedHostId, scope.expectedViewerId, scope.userId].every(
      (id) => typeof id === 'string' && cohostUuid.test(id),
    ) ||
    scope.userId === scope.expectedHostId
  )
    return unknown;
  const host = scope.expectedViewerId === scope.expectedHostId;
  const ownStepDown = !add && !host && scope.expectedViewerId === scope.userId;
  if (!host && !ownStepDown) return unknown;
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  let currentState: EventView['state'];
  try {
    const me = await api<ProfileView>('/api/v1/users/me', read);
    if (me?.userId !== scope.expectedViewerId) return unknown;
    const current = await api<EventView>(`/api/v1/events/${scope.eventId}`, read);
    if (
      current?.id !== scope.eventId ||
      current.hostId !== scope.expectedHostId ||
      (!ownStepDown && current.state !== 'SCHEDULED') ||
      !['SCHEDULED', 'CANCELLED', 'COMPLETED'].includes(current.state) ||
      current.canManage !== true ||
      !exactCohostIds(current) ||
      current.cohostIds.includes(scope.userId) === add
    )
      return unknown;
    currentState = current.state;
  } catch {
    return unknown;
  }
  try {
    const updated = await api<EventView>(
      add
        ? `/api/v1/events/${scope.eventId}/cohosts`
        : `/api/v1/events/${scope.eventId}/cohosts/${scope.userId}`,
      {
        method: add ? 'POST' : 'DELETE',
        ...(add ? { body: { userId: scope.userId } } : {}),
        ...read,
        noRetry: true,
      },
    );
    if (
      updated?.id !== scope.eventId ||
      updated.hostId !== scope.expectedHostId ||
      updated.state !== currentState ||
      updated.canManage !== host ||
      !exactCohostIds(updated) ||
      updated.cohostIds.includes(scope.userId) !== add ||
      (ownStepDown && updated.viewerRsvp !== 'GOING' && updated.onlineUrl != null)
    )
      return unknown;
    // Browser needs only the authorized row confirmation or its own authority retirement, never the full event.
    return { ok: true, cohost: add, ...(ownStepDown ? { authorityRetired: true as const } : {}) };
  } catch (error) {
    if (!ownStepDown && error instanceof ApiError && [400, 422].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}
export async function addCohost(scope: CohostScope): Promise<CohostReceipt> {
  return changeCohost(scope, true);
}
export async function removeCohost(scope: CohostScope): Promise<CohostReceipt> {
  return changeCohost(scope, false);
}
