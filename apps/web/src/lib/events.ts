import type { EventState, EventView, EventVisibility, RsvpStatus } from './types';

/**
 * Event labelling and viewer-state derivation.
 *
 * <h2>Why the visibility copy needs sentences and not words</h2>
 * Two of the six values mean close to the opposite of what a person would assume, and both mistakes are the kind
 * somebody only discovers after they have already shared something:
 *
 *   - **`PRIVATE` means "invited", not "only me".** On a post, `PRIVATE` is the narrowest audience there is. On
 *     an event it maps to a custom audience whose member list *is* the invite list, so a private event is
 *     readable by everybody the host invites and nobody else. A host who reads "Private" as "nobody but me" and
 *     then invites forty people has been misled by one word.
 *   - **`COMMUNITY` is not narrower than `FOLLOWERS`.** It maps to a public audience gated by the container, so
 *     a community member who does not follow the host *can* see it, while a follower who is not a member cannot.
 *     Anyone reading the six values as a ladder from wide to narrow will get this one wrong.
 *
 * So each label carries a sentence naming who can actually read the event. A bare word here would be accurate
 * and actively misleading.
 */

export function visibilityLabel(visibility: EventVisibility): string {
  switch (visibility) {
    case 'PUBLIC':
      return 'Public';
    case 'FOLLOWERS':
      return 'Followers';
    case 'FRIENDS':
      return 'Friends';
    case 'CLOSE_FRIENDS':
      return 'Close friends';
    case 'COMMUNITY':
      return 'Community';
    case 'PRIVATE':
      return 'Invite only';
    default:
      // A visibility added to the server after this client shipped. A neutral word beats rendering
      // SCREAMING_SNAKE_CASE at a person, and beats guessing which of the six it resembles.
      return 'Limited';
  }
}

/** Who can read the event, in one sentence. Shown wherever a visibility is shown. */
export function visibilityExplanation(visibility: EventVisibility): string {
  switch (visibility) {
    case 'PUBLIC':
      return 'Anyone can find this event, including people without an account.';
    case 'FOLLOWERS':
      return 'People who follow you can see this event. It does not appear in discovery.';
    case 'FRIENDS':
      return 'Your friends can see this event. It does not appear in discovery.';
    case 'CLOSE_FRIENDS':
      return 'Only your close friends can see this event.';
    case 'COMMUNITY':
      return 'Members of the community can see this event, whether or not they follow you. People who follow you but are not members cannot.';
    case 'PRIVATE':
      return 'Only people you invite can see this event. To everybody else it does not appear to exist.';
    default:
      return 'Some people cannot see this event.';
  }
}

export function rsvpLabel(status: RsvpStatus | undefined): string {
  switch (status) {
    case 'GOING':
      return 'Going';
    case 'INTERESTED':
      return 'Interested';
    case 'NOT_GOING':
      return "Can't go";
    default:
      // Deliberately not "No" or "Declined": an unanswered event is not a refusal, and the two are stored
      // differently server-side precisely so they can be told apart.
      return 'Not answered';
  }
}

export function stateLabel(state: EventState): string {
  switch (state) {
    case 'SCHEDULED':
      return 'Scheduled';
    case 'CANCELLED':
      return 'Cancelled';
    case 'COMPLETED':
      return 'Finished';
    default:
      return 'Unavailable';
  }
}

/**
 * Whether the event still accepts an answer. Mirrors `EventState.acceptsAttendance()`.
 *
 * Used to decide whether the RSVP controls render at all. A cancelled event stays readable — that is the whole
 * point of cancelling rather than deleting — but answering it returns a 400, so the buttons are absent rather
 * than present and failing.
 */
export function acceptsAttendance(event: EventView): boolean {
  return event.state === 'SCHEDULED';
}

/**
 * Whether the viewer will be shown the join link once they say they are going.
 *
 * Deliberately not "does the link exist": the server withholds `onlineUrl` from everybody who has not committed,
 * so its absence on an online event is normal. This exists so the UI can say "the link appears when you say
 * you're going" instead of rendering a gap that looks like missing data.
 */
export function joinLinkWithheld(event: EventView): boolean {
  return event.online && event.onlineUrl === undefined && event.viewerRsvp !== 'GOING';
}

/**
 * The event's start, formatted in the timezone the host chose.
 *
 * <h2>The host's zone, not the reader's, and that is the harder call</h2>
 * Showing a reader their own local time is usually right and is wrong here. An event carries the zone the host
 * meant "7pm" in, and for anything physical that zone is the only one that matters — a venue does not open at
 * the reader's 7pm. Rendering "2:30 PM" to somebody in another country for a talk happening at 7pm in Berlin is
 * a number they cannot use and will not question.
 *
 * So the zone is named in the output, always. `Intl` with `timeZoneName: 'short'` is what makes that possible
 * without a timezone library.
 *
 * The fallback is a plain ISO string rather than a thrown error: a malformed zone from the server should degrade
 * to something a person can still read, not blank the page.
 */
export function eventTime(startsAt: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timezone,
      timeZoneName: 'short',
    }).format(new Date(startsAt));
  } catch {
    return startsAt;
  }
}

/** Where the event is, in one phrase. `undefined` when the host named neither a venue nor a link. */
export function venueSummary(event: EventView): string | undefined {
  if (event.online) {
    return event.locationName ? `Online and ${event.locationName}` : 'Online';
  }
  return event.locationName;
}
