import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { EventAttendeeView, EventView, Page, RsvpStatus } from '@/lib/types';
import { relativeTime } from '@/lib/format';
import { NOINDEX } from '@/lib/seo';
import { getFormatLocale, getT } from '@/i18n/server';
import { Avatar } from '@/app/(app)/Avatar';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('events.attendeesTitle'), robots: NOINDEX };
}

/**
 * The full attendee roster, filterable by answer and paged by cursor. Host and co-hosts only.
 *
 * The event page shows the first page inline; this is where a host with more answers than fit there reads the
 * rest. `GET /events/{id}/attendees` is 404 to anybody else who can see the event (the roster is not a resource
 * worth confirming exists), so a non-manager reaching this URL gets the same 404 the API gives.
 *
 * The cursor is bound to the caller and the filter server-side, so changing the filter starts from the top.
 */
const FILTERS: { key: 'ALL' | RsvpStatus; label: string }[] = [
  { key: 'ALL', label: 'events.attendeesAll' },
  { key: 'GOING', label: 'events.rsvp.going' },
  { key: 'INTERESTED', label: 'events.rsvp.interested' },
  { key: 'NOT_GOING', label: 'events.rsvp.notGoing' },
];
const PAGE_SIZE = 50;

function isFilter(value: string | undefined): value is RsvpStatus {
  return value === 'GOING' || value === 'INTERESTED' || value === 'NOT_GOING';
}

export default async function AttendeesPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<{ status?: string; cursor?: string }>;
}) {
  const { eventId } = await params;
  const { status: rawStatus, cursor } = await searchParams;
  const status = isFilter(rawStatus) ? rawStatus : undefined;
  const t = await getT();
  const locale = await getFormatLocale();

  let event: EventView;
  try {
    event = await api<EventView>(`/api/v1/events/${encodeURIComponent(eventId)}`);
  } catch (caught) {
    if (caught instanceof ApiError && (caught.status === 404 || caught.status === 400)) {
      notFound();
    }
    throw caught;
  }
  if (!event.canManage) {
    notFound();
  }

  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (status) query.set('status', status);
  if (cursor) query.set('cursor', cursor);
  let roster: Page<EventAttendeeView> | null = null;
  let error: string | null = null;
  try {
    roster = await api<Page<EventAttendeeView>>(`/api/v1/events/${event.id}/attendees?${query}`);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('events.rosterError');
  }

  const href = (next: { status?: RsvpStatus; cursor?: string }) => {
    const params = new URLSearchParams();
    if (next.status) params.set('status', next.status);
    if (next.cursor) params.set('cursor', next.cursor);
    const suffix = params.toString();
    return `/e/${event.id}/attendees${suffix ? `?${suffix}` : ''}`;
  };

  return (
    <section aria-labelledby="attendees-heading" className="space-y-16">
      <div>
        <Link
          href={`/e/${event.id}`}
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('events.backToEvent')}
        </Link>
        <h1 id="attendees-heading" className="mt-4 text-xl">
          {t('events.attendeesTitle')}
        </h1>
        <p className="mt-4 text-sm text-text-muted">
          {event.title} ·{' '}
          {t('events.attendeesCounts', {
            going: event.goingCount,
            interested: event.interestedCount,
          })}
        </p>
      </div>

      <nav aria-label={t('events.attendeesFilter')} className="flex flex-wrap gap-8">
        {FILTERS.map((filter) => {
          const active = (filter.key === 'ALL' && !status) || filter.key === status;
          return (
            <Link
              key={filter.key}
              href={href(filter.key === 'ALL' ? {} : { status: filter.key })}
              aria-current={active ? 'page' : undefined}
              className={active ? 'nx-btn-primary px-12' : 'nx-btn-secondary px-12'}
            >
              {t(filter.label as Parameters<typeof t>[0])}
            </Link>
          );
        })}
      </nav>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{error}</p>
          <Link href={href(status ? { status } : {})} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : roster && roster.items.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted" role="status">
          {cursor ? t('events.attendeesNoMore') : t('events.nobodyAnswered')}
        </p>
      ) : roster ? (
        <>
          <ul className="nx-card divide-y divide-border">
            {roster.items.map((attendee) => (
              <li key={attendee.userId} className="flex items-center gap-12 p-12">
                <Avatar displayName={attendee.displayName} size="sm" />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/u/${attendee.handle}`}
                    className="nx-focusable block truncate rounded-sm text-sm font-medium text-text hover:underline"
                  >
                    {attendee.displayName}
                  </Link>
                  <p className="truncate text-xs text-text-muted">
                    @{attendee.handle} ·{' '}
                    <time dateTime={attendee.respondedAt}>
                      {relativeTime(attendee.respondedAt, locale)}
                    </time>
                  </p>
                </div>
                {attendee.invited ? (
                  <span className="shrink-0 text-2xs text-text-subtle">{t('events.invited')}</span>
                ) : null}
                {event.cohostIds.includes(attendee.userId) ? (
                  <span className="shrink-0 text-2xs font-semibold text-accent-text">
                    {t('events.cohostBadge')}
                  </span>
                ) : null}
                <span className="shrink-0 text-xs text-text-muted">
                  {attendee.status === 'GOING'
                    ? t('events.rsvp.going')
                    : attendee.status === 'INTERESTED'
                      ? t('events.rsvp.interested')
                      : t('events.rsvp.notGoing')}
                </span>
              </li>
            ))}
          </ul>
          {roster.nextCursor ? (
            <nav aria-label={t('events.attendeesPagination')} className="flex justify-center">
              <Link
                href={href({ ...(status ? { status } : {}), cursor: roster.nextCursor })}
                className="nx-btn-secondary"
              >
                {t('events.attendeesMore')}
              </Link>
            </nav>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
