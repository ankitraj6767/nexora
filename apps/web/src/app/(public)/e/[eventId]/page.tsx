import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { publicEventCalendar } from '@/lib/event-calendar';
import type { EventAttendeeView, EventView, Page } from '@/lib/types';
import {
  acceptsAttendance,
  eventTime,
  rsvpLabel,
  venueSummary,
  visibilityExplanation,
  visibilityLabel,
} from '@/lib/events';
import { Avatar } from '@/app/(app)/Avatar';
import { RsvpControls } from './RsvpControls';
import { HostControls } from './HostControls';
import { InvitePanel, type InviteCandidate } from './InvitePanel';
import { CohostButton, CohostCount, CohostRosterProvider } from './CohostButton';
import { hydratePeople } from '@/lib/people';
import { getViewer } from '@/lib/viewer';
import { readViewerMetadata } from '@/lib/viewer-metadata';
import { NOINDEX, absoluteUrl, describe, publicMetadata } from '@/lib/seo';
import { getT } from '@/i18n/server';
import { JsonLd } from '@/app/JsonLd';
import type { FriendView, MetaConfig, PostView } from '@/lib/types';
import { EventDiscussion } from './EventDiscussion';
import { DISCUSSION_PAGE_SIZE, discussionStanding } from './discussion-config';
import { exactDiscussionPage } from '@/lib/event-discussion-receipt';
import { isEventViewerId } from '@/lib/event-list-position';

/**
 * A single event.
 *
 * <h2>Every refusal to read is a 404, and this page does not try to tell them apart</h2>
 * An id that was never issued, a `PRIVATE` event the viewer was not invited to, a `FOLLOWERS` event by somebody
 * they do not follow, a `COMMUNITY` event in a community they cannot read, and an event whose host has blocked
 * them all return `EVENT_NOT_FOUND`. That is deliberate on the server — a private event's existence is the thing
 * being withheld — so distinguishing them here would undo it.
 *
 * <h2>A cancelled event still renders, fully</h2>
 * With its reason, its time and its roster. That is the entire point of cancelling rather than deleting: the
 * people who said they were going need to find out, and an event that vanishes tells them nothing. What is
 * withdrawn is the ability to *act* — the RSVP controls are absent rather than present and failing, because the
 * server refuses an answer on a closed event with a 400.
 *
 * <h2>The roster is host-only and answers 404, not 403</h2>
 * So it is fetched with `.catch(() => null)` and its absence is treated as "not for me" rather than as an error.
 * A 403 would have told a viewer there is a list of people to be seen, which is why the server does not send one.
 */

const ROSTER_PAGE_SIZE = 100;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventId: string }>;
}): Promise<Metadata> {
  const { eventId } = await params;
  const t = await getT();
  /*
   * A host-blocked signed-in visitor must not receive otherwise-public event copy in metadata.
   * Reapply that viewer's gate first, then describe only the same event's PUBLIC anonymous
   * projection. Private, denied, or uncertain reads get a neutral noindex title.
   *
   * `onlineUrl` is deliberately never in metadata even when the server sent it. A joining link
   * in a description is a joining link in every unfurl and crawler cache.
   */
  const { publicRecord: event } = await readViewerMetadata(
    (anonymous) => api<EventView>(`/api/v1/events/${eventId}`, { anonymous }),
    (record) => record.id,
  );
  if (event?.visibility !== 'PUBLIC') {
    return { title: t('search.eventLabel'), robots: NOINDEX };
  }
  const when = `${eventTime(event.startsAt, event.timezone)}${
    venueSummary(event) ? ` · ${venueSummary(event)}` : ''
  }`;
  return publicMetadata({
    title: t('events.metaTitle', { title: event.title, brand: brand.name }),
    description: describe(`${when}. ${event.description ?? ''}`) ?? when,
    path: `/e/${event.id}`,
    indexable: event.state === 'SCHEDULED',
  });
}

export default async function EventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const [viewer, t] = await Promise.all([getViewer(), getT()]);
  const anonymous = viewer.kind !== 'signed-in';

  let event: EventView;
  try {
    event = await api<EventView>(`/api/v1/events/${eventId}`, { anonymous });
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      notFound();
    }
    throw caught;
  }
  if (anonymous && event.visibility !== 'PUBLIC') {
    // Written out, not inferred from the API's gate — see the post page.
    notFound();
  }

  // Host-only, and 404 to everybody else — so null means "not mine to see", not "broken".
  const roster = event.canManage
    ? await api<Page<EventAttendeeView>>(
        `/api/v1/events/${eventId}/attendees?limit=${ROSTER_PAGE_SIZE}`,
      ).catch(() => null)
    : null;

  /*
   * The discussion thread's first page, and the server's post body limit for its composer. Both degrade rather
   * than take the page down: a failed thread renders its own error with a retry, and a missing config falls
   * back to the thread's own 5000-character cap.
   */
  const discussionViewer =
    viewer.kind === 'signed-in'
      ? isEventViewerId(viewer.me.userId)
        ? viewer.me.userId
        : undefined
      : viewer.kind === 'anonymous'
        ? null
        : undefined;
  const [discussion, meta] = await Promise.all([
    discussionViewer === undefined
      ? Promise.resolve(null)
      : api<Page<PostView>>(`/api/v1/events/${eventId}/discussion?limit=${DISCUSSION_PAGE_SIZE}`, {
          anonymous,
          expectedStatus: 200,
          rejectRedirect: true,
          noRetry: true,
        })
          .then((page) => exactDiscussionPage(page, discussionViewer))
          .catch(() => null),
    api<MetaConfig>('/api/v1/meta/config', { anonymous: true }).catch(() => null),
  ]);
  const venue = venueSummary(event);
  const cancelled = event.state === 'CANCELLED';
  const calendar =
    typeof event.id === 'string' && event.id.toLowerCase() === eventId.toLowerCase()
      ? publicEventCalendar(event, brand.name, new Date())
      : null;

  // The same verified owner as the signed-in shell scopes all current event controls.
  const viewerId = viewer.kind === 'signed-in' ? viewer.me.userId : undefined;
  const isHost = viewerId !== undefined && viewerId === event.hostId;
  const isCohost = viewerId !== undefined && event.cohostIds.includes(viewerId);

  // Invite candidates: the viewer's friends, minus anybody already on the guest list.
  let candidates: InviteCandidate[] = [];
  if (event.canManage && viewerId && event.state === 'SCHEDULED') {
    const friends =
      (await api<FriendView[]>(`/api/v1/graph/friends/${viewerId}?limit=200`).catch(() => null)) ??
      [];
    const answered = new Set((roster?.items ?? []).map((attendee) => attendee.userId));
    const people = await hydratePeople(
      friends.map((friend) => friend.userId).filter((id) => !answered.has(id)),
    );
    candidates = [...people.values()].map((person) => ({
      userId: person.userId,
      handle: person.handle,
      displayName: person.displayName ?? person.handle,
    }));
  }

  /*
   * Structured data for a public event. The venue is a named Place or an unnamed VirtualLocation — never with
   * the joining URL, for the reason given on generateMetadata.
   */
  const structured =
    anonymous && event.visibility === 'PUBLIC'
      ? {
          '@context': 'https://schema.org',
          '@type': 'Event',
          name: event.title,
          url: absoluteUrl(`/e/${event.id}`),
          startDate: event.startsAt,
          ...(event.endsAt ? { endDate: event.endsAt } : {}),
          ...(event.description ? { description: event.description } : {}),
          eventStatus:
            event.state === 'CANCELLED'
              ? 'https://schema.org/EventCancelled'
              : 'https://schema.org/EventScheduled',
          eventAttendanceMode: event.online
            ? 'https://schema.org/OnlineEventAttendanceMode'
            : 'https://schema.org/OfflineEventAttendanceMode',
          location: event.online
            ? { '@type': 'VirtualLocation' }
            : { '@type': 'Place', name: event.locationName ?? event.title },
          ...(event.hostHandle
            ? {
                organizer: {
                  '@type': 'Person',
                  name: event.hostDisplayName ?? event.hostHandle,
                  url: absoluteUrl(`/u/${event.hostHandle}`),
                },
              }
            : {}),
        }
      : null;

  const editableCohosts = isHost && event.state === 'SCHEDULED';
  const hostCohostIds = editableCohosts ? event.cohostIds : [];
  return (
    <CohostRosterProvider
      initialIds={hostCohostIds}
      eventId={event.id}
      viewerId={viewerId}
      key={JSON.stringify([viewerId, event.id, editableCohosts, [...hostCohostIds].sort()])}
    >
      <div className="space-y-16">
        {structured ? <JsonLd data={structured} /> : null}
        {anonymous ? null : (
          <div className="flex items-center gap-12">
            <Link
              href="/events"
              aria-label={t('events.backToEvents')}
              className="nx-btn-ghost px-8"
            >
              <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                ←
              </span>
            </Link>
          </div>
        )}

        <article className="nx-card p-16">
          <header className="space-y-8">
            <div className="flex flex-wrap items-center gap-6">
              {cancelled ? (
                <span className="rounded-full bg-danger-subtle px-6 text-2xs font-semibold text-danger">
                  {t('events.cancelled')}
                </span>
              ) : null}
              {event.state === 'COMPLETED' ? (
                <span className="rounded-full border border-border px-6 text-2xs font-medium text-text-muted">
                  {t('events.finished')}
                </span>
              ) : null}
              <span
                title={visibilityExplanation(event.visibility)}
                className="rounded-full border border-border px-6 text-2xs font-medium text-text-muted"
              >
                {visibilityLabel(event.visibility)}
              </span>
              {event.viewerInvited ? (
                <span className="rounded-full bg-accent-subtle px-6 text-2xs font-semibold text-accent-text">
                  {t('events.youWereInvited')}
                </span>
              ) : null}
            </div>

            <h1
              className={`text-xl font-bold ${cancelled ? 'text-text-muted line-through' : 'text-text'}`}
            >
              {event.title}
            </h1>

            {/*
            The cancellation reason sits directly under the title, above everything else. Somebody who arrives
            from a reminder or a shared link needs to know before they read the time and the venue — those are
            now facts about an event that is not happening.
          */}
            {cancelled && event.cancelReason ? (
              <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-text">
                <span className="font-semibold">{t('events.cancelledByHost')}</span>
                {event.cancelReason}
              </p>
            ) : null}

            <p className="text-sm text-text">
              <time dateTime={event.startsAt} className="font-medium">
                {eventTime(event.startsAt, event.timezone)}
              </time>
              {/*
              The end time is shown only when the host set one, and without repeating the zone — it is the same
              zone, and saying it twice reads as two different times.
            */}
              {event.endsAt ? (
                <>
                  <span aria-hidden="true"> — </span>
                  <time dateTime={event.endsAt}>{eventTime(event.endsAt, event.timezone)}</time>
                </>
              ) : null}
            </p>

            {venue ? <p className="text-sm text-text-muted">{venue}</p> : null}

            {calendar ? (
              <div className="space-y-4">
                <a
                  href={`data:text/calendar;charset=utf-8,${encodeURIComponent(calendar)}`}
                  download="event.ics"
                  aria-describedby="event-calendar-snapshot"
                  className="nx-btn-secondary"
                >
                  {t('events.calendarDownload')}
                </a>
                <p id="event-calendar-snapshot" className="text-xs text-text-muted">
                  {t('events.calendarSnapshot')}
                </p>
              </div>
            ) : null}
          </header>

          <div className="mt-16 flex items-center gap-8 border-t border-border pt-16">
            {event.hostHandle ? (
              <Link
                href={`/u/${event.hostHandle}`}
                className="nx-focusable rounded-full"
                tabIndex={-1}
                aria-hidden="true"
              >
                <Avatar displayName={event.hostDisplayName ?? event.hostHandle} size="md" />
              </Link>
            ) : (
              <Avatar displayName={event.title} size="md" />
            )}
            <div className="min-w-0">
              {event.hostHandle ? (
                <Link
                  href={`/u/${event.hostHandle}`}
                  className="nx-focusable block truncate rounded-sm text-sm font-semibold text-text hover:underline"
                >
                  {event.hostDisplayName ?? event.hostHandle}
                </Link>
              ) : (
                /*
                The host's profile did not resolve for this viewer — deactivated, or a privacy setting. Named
                rather than left blank, because an event with no visible host looks like broken data.
              */
                <span className="block text-sm font-semibold text-text-muted">
                  {t('events.aBrandAccount', { brand: brand.name })}
                </span>
              )}
              <p className="text-xs text-text-subtle">
                {t('events.host.label')}
                {editableCohosts ? (
                  <CohostCount />
                ) : event.cohostIds.length > 0 ? (
                  <>
                    <span aria-hidden="true"> · </span>
                    {t('events.withCohosts', { count: event.cohostIds.length })}
                  </>
                ) : null}
              </p>
            </div>
          </div>

          {event.description ? (
            <p className="mt-16 whitespace-pre-wrap border-t border-border pt-16 text-sm text-text">
              {event.description}
            </p>
          ) : null}

          {/* ----------------------------------------------------------- counts */}

          <div className="mt-16 flex flex-wrap gap-16 border-t border-border pt-16 text-sm">
            <p>
              <span className="font-semibold text-text">{event.goingCount}</span>
              <span className="text-text-muted"> {t('events.goingWord')}</span>
            </p>
            {/*
            Both counts, labelled, and only here. On a list row two numbers invite the reader to add them, and
            they are not additive: going is a commitment, interested is a click.
          */}
            <p>
              <span className="font-semibold text-text">{event.interestedCount}</span>
              <span className="text-text-muted"> {t('events.interestedWord')}</span>
            </p>
          </div>
        </article>

        {/* ------------------------------------------------------------- rsvp */}

        {acceptsAttendance(event) ? (
          <section aria-labelledby="rsvp-heading" className="nx-card space-y-12 p-16">
            <h2 id="rsvp-heading" className="text-base font-semibold text-text">
              {t('events.areYouGoing')}
            </h2>
            {anonymous ? (
              <Link href="/login" className="nx-btn-primary">
                {t('public.signInToRsvp')}
              </Link>
            ) : viewerId ? (
              <RsvpControls key={`${viewerId}:${event.id}`} event={event} viewerId={viewerId} />
            ) : (
              <p role="alert" className="text-sm text-danger">
                {t('events.rsvp.unconfirmed')}
              </p>
            )}
          </section>
        ) : anonymous ? null : (
          /*
          No controls on a closed event, and the reason is said rather than left to a disabled button. The server
          refuses an answer with a 400, so a button here would look available and fail — and the viewer's existing
          answer is still worth showing, because "I said I was going to the thing that got cancelled" is exactly
          the state they are trying to confirm.
        */
          <section aria-labelledby="rsvp-heading" className="nx-card space-y-8 p-16">
            <h2 id="rsvp-heading" className="text-base font-semibold text-text">
              {t('events.rsvp.yourAnswer')}
            </h2>
            <p className="text-sm text-text">{rsvpLabel(event.viewerRsvp)}</p>
            <p className="text-xs text-text-muted">
              {cancelled ? t('events.closedCancelled') : t('events.closedFinished')}
            </p>
          </section>
        )}

        {/* ------------------------------------------------------------- host controls */}

        {event.canManage && viewerId ? (
          <HostControls key={`${viewerId}:${event.id}`} event={event} viewerId={viewerId} />
        ) : null}

        {event.canManage && viewerId && event.state === 'SCHEDULED' ? (
          <section aria-labelledby="invite-heading" className="nx-card space-y-12 p-16">
            <h2 id="invite-heading" className="text-base font-semibold text-text">
              {t('events.invitePeople')}
            </h2>
            <InvitePanel
              key={`${viewerId}:${event.id}`}
              eventId={event.id}
              expectedHostId={event.hostId}
              viewerId={viewerId}
              candidates={candidates}
            />
          </section>
        ) : null}

        {isCohost && !isHost && viewerId ? (
          <section className="nx-card flex flex-wrap items-center justify-between gap-8 p-16">
            <p className="text-sm text-text">{t('events.youAreCohost')}</p>
            <CohostButton
              eventId={event.id}
              expectedHostId={event.hostId}
              viewerId={viewerId}
              userId={viewerId}
              mode="step-down"
              name=""
            />
          </section>
        ) : null}

        {/* ------------------------------------------------------------- roster */}

        {event.canManage ? (
          <section aria-labelledby="roster-heading" className="space-y-8">
            <h2 id="roster-heading" className="text-base font-semibold text-text">
              {t('events.whoAnswered')}
            </h2>

            {roster === null ? (
              <div role="alert" className="nx-card p-24 text-center">
                <p className="text-sm text-text">{t('events.rosterError')}</p>
              </div>
            ) : roster.items.length === 0 ? (
              <div className="nx-card p-24 text-center">
                <p className="text-sm text-text">{t('events.nobodyAnswered')}</p>
              </div>
            ) : (
              <>
                <ul className="nx-card divide-y divide-border">
                  {roster.items.map((attendee) => (
                    <li key={attendee.userId} className="flex items-center gap-12 p-12">
                      <Link
                        href={`/u/${attendee.handle}`}
                        className="nx-focusable rounded-full"
                        tabIndex={-1}
                        aria-hidden="true"
                      >
                        <Avatar displayName={attendee.displayName} size="sm" />
                      </Link>
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/u/${attendee.handle}`}
                          className="nx-focusable block truncate rounded-sm text-sm font-medium text-text hover:underline"
                        >
                          {attendee.displayName}
                        </Link>
                        <p className="truncate text-xs text-text-muted">@{attendee.handle}</p>
                      </div>
                      {attendee.invited ? (
                        <span className="shrink-0 text-2xs text-text-subtle">
                          {t('events.invited')}
                        </span>
                      ) : null}
                      {!editableCohosts && event.cohostIds.includes(attendee.userId) ? (
                        <span className="shrink-0 text-2xs font-semibold text-accent-text">
                          {t('events.cohostBadge')}
                        </span>
                      ) : null}
                      <span className="shrink-0 text-xs text-text-muted">
                        {rsvpLabel(attendee.status)}
                      </span>
                      {editableCohosts &&
                      attendee.userId !== event.hostId &&
                      (attendee.status === 'GOING' ||
                        attendee.status === 'INTERESTED' ||
                        event.cohostIds.includes(attendee.userId)) ? (
                        <CohostButton
                          eventId={event.id}
                          expectedHostId={event.hostId}
                          viewerId={viewerId ?? ''}
                          userId={attendee.userId}
                          mode={event.cohostIds.includes(attendee.userId) ? 'remove' : 'add'}
                          name={attendee.displayName}
                          canAdd={attendee.status === 'GOING' || attendee.status === 'INTERESTED'}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>

                {/*
                The roster can legitimately be shorter than the counts above: a row whose account no longer
                resolves is omitted. Said in prose when the numbers disagree, because a host comparing "12 going"
                with ten names will otherwise assume the page is broken.

                The full, filterable and paged roster is its own page; this is the first page of it.
              */}
                {roster.items.length < event.goingCount + event.interestedCount &&
                !roster.nextCursor ? (
                  <p className="text-2xs text-text-subtle">{t('events.rosterIncomplete')}</p>
                ) : null}
                <Link href={`/e/${event.id}/attendees`} className="nx-btn-secondary">
                  {t('events.attendeesSeeAll')}
                </Link>
              </>
            )}
          </section>
        ) : null}
        {/* ------------------------------------------------------------- discussion */}
        {discussionViewer === undefined ? (
          <section aria-labelledby="discussion-heading" className="nx-card space-y-8 p-16">
            <h2 id="discussion-heading">{t('events.discussion.title')}</h2>
            <p role="alert">{t('events.discussion.scopeChanged')}</p>
            <a
              href={`/e/${event.id}#discussion-heading`}
              target="_blank"
              rel="noreferrer"
              className="nx-focusable underline"
            >
              {t('events.discussion.reviewThread')}
            </a>
          </section>
        ) : (
          <EventDiscussion
            key={JSON.stringify([event.id, discussionViewer, discussionStanding(event)])}
            eventId={event.id}
            initial={discussion}
            standing={discussionStanding(event)}
            viewer={discussionViewer}
            bodyMaxChars={Math.min(meta?.postBodyMaxChars ?? 5000, 5000)}
          />
        )}
      </div>
    </CohostRosterProvider>
  );
}
