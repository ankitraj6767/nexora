import Link from 'next/link';
import type { EventView } from '@/lib/types';
import {
  eventTime,
  rsvpLabel,
  venueSummary,
  visibilityExplanation,
  visibilityLabel,
} from '@/lib/events';
import { brand } from '@nexora/design-tokens';
import { getT } from '@/i18n/server';
import { Avatar } from '../Avatar';

/**
 * One event, as a row.
 *
 * <h2>The time is shown in the host's zone, and the zone is named</h2>
 * `eventTime` renders in `event.timezone` with the abbreviation appended, rather than converting to the reader's
 * local time. For anything physical the host's zone is the only one that matters — a venue does not open at the
 * reader's 7pm — and a converted time with no zone label is a number somebody will act on and get wrong. The
 * machine-readable value goes in `<time dateTime>` so assistive technology and copy-paste both get the instant.
 *
 * <h2>What is deliberately not shown</h2>
 * `interestedCount`. Two counts on a scannable row invites the reader to add them, and they are not additive in
 * any meaningful sense: "going" is a commitment and "interested" is a click. The detail page shows both, where
 * there is room to label them.
 *
 * `onlineUrl` is never on a card even when the server sent it. A join link belongs on the event, next to the
 * time, not in a list somebody is scrolling past — and putting it here would make it one careless screenshot
 * away from public.
 */
export async function EventCard({ event }: { event: EventView }) {
  const t = await getT();
  const cancelled = event.state === 'CANCELLED';
  const venue = venueSummary(event);

  return (
    <div className="flex items-start gap-12 p-12">
      <Link
        href={`/e/${event.id}`}
        className="nx-focusable rounded-full"
        tabIndex={-1}
        aria-hidden="true"
      >
        <Avatar displayName={event.hostDisplayName ?? event.title} size="md" />
      </Link>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-6">
          <Link
            href={`/e/${event.id}`}
            className={`nx-focusable truncate rounded-sm text-sm font-semibold hover:underline ${
              cancelled ? 'text-text-muted line-through' : 'text-text'
            }`}
          >
            {event.title}
          </Link>

          {/*
            Cancellation is the loudest thing on the row when it applies. An attendee scanning their list needs
            to see it without opening anything — the whole reason a cancelled event stays readable instead of
            disappearing is so the people who were going find out.
          */}
          {cancelled ? (
            <span className="shrink-0 rounded-full bg-danger-subtle px-6 text-2xs font-semibold text-danger">
              {t('events.cancelled')}
            </span>
          ) : null}

          {event.state === 'COMPLETED' ? (
            <span className="shrink-0 rounded-full border border-border px-6 text-2xs font-medium text-text-muted">
              {t('events.finished')}
            </span>
          ) : null}

          {/*
            The visibility badge is omitted for public events. Every event in discovery is public, so a badge
            saying so on every row is noise; it earns its place only where it tells the reader something.
          */}
          {event.visibility !== 'PUBLIC' ? (
            <span
              title={visibilityExplanation(event.visibility)}
              className="shrink-0 rounded-full border border-border px-6 text-2xs font-medium text-text-muted"
            >
              {visibilityLabel(event.visibility)}
            </span>
          ) : null}

          {/*
            "Hosting" covers host and co-host alike, deliberately. `canManage` is the only field that says the
            viewer can act on the event, and telling the two apart would need the viewer's own id compared
            against `hostId` — which this row does not have and should not fetch to draw a badge. A co-host can
            edit, cancel and invite, so "Hosting" is true of them in every sense a reader of this list cares
            about; the detail page is where the distinction becomes real, because only a host may appoint
            co-hosts.
          */}
          {event.canManage ? (
            <span className="shrink-0 rounded-full bg-accent-subtle px-6 text-2xs font-semibold text-accent-text">
              {t('events.hosting')}
            </span>
          ) : null}

          {event.viewerRsvp ? (
            <span className="shrink-0 text-2xs text-text-subtle">
              {rsvpLabel(event.viewerRsvp)}
            </span>
          ) : event.viewerInvited ? (
            <span className="shrink-0 rounded-full bg-accent-subtle px-6 text-2xs font-semibold text-accent-text">
              {t('events.invited')}
            </span>
          ) : null}
        </div>

        <p className="mt-2 text-xs text-text-muted">
          <time dateTime={event.startsAt}>{eventTime(event.startsAt, event.timezone)}</time>
          {venue ? (
            <>
              <span aria-hidden="true"> · </span>
              {venue}
            </>
          ) : null}
        </p>

        <p className="mt-2 text-xs text-text-subtle">
          {event.hostHandle
            ? t('events.hostedBy', { handle: event.hostHandle })
            : t('events.hostedByAccount', { brand: brand.name })}
          <span aria-hidden="true"> · </span>
          {t('events.going', { count: event.goingCount })}
        </p>

        {event.description ? (
          <p className="mt-6 line-clamp-2 text-xs text-text">{event.description}</p>
        ) : null}
      </div>
    </div>
  );
}
