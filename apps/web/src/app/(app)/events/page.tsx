import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { EventView, Page } from '@/lib/types';
import { getT } from '@/i18n/server';
import { RetryFeedButton } from '../feed/RetryFeedButton';
import { EventCard } from './EventCard';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav.events') };
}

/**
 * Event discovery, the caller's own events, and their invitations.
 *
 * <h2>Three lists, three different envelopes, and only one of them pages</h2>
 * `GET /events` returns `Page<EventView>` with a working cursor. `GET /events/mine` and
 * `GET /events/invitations` also return `Page<EventView>` — but their `nextCursor` is **always null**: the
 * service builds `Page.last(...)` unconditionally and decodes an incoming cursor only to validate it. So this
 * page must not grow a "more" control on either, and where a list is genuinely truncated it says so in prose
 * rather than offering a button that renders once and never works.
 *
 * <h2>Discovery is ascending, unlike every other list in the product</h2>
 * Soonest first. That is the opposite of the feed and it is what an events list needs: what a reader wants is
 * what is happening next, and a recency ordering would put an event created this morning for December above one
 * starting tonight. Worth stating because a future reader will otherwise "fix" it.
 *
 * <h2>Discovery only ever contains PUBLIC, SCHEDULED, future events</h2>
 * Filtered in SQL, then the audience gate runs per candidate on top — so a page can come back short because the
 * host blocked the viewer. End of list is therefore `nextCursor == null` and never a short page.
 *
 * A cancelled event leaves discovery but stays readable at its own URL, which is why it can still appear under
 * "Your events" with a cancelled badge.
 */

const PAGE_SIZE = 20;

export default async function EventsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const t = await getT();

  const discoverQuery = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor) {
    discoverQuery.set('cursor', cursor);
  }

  const [discover, mine, invitations] = await Promise.all([
    api<Page<EventView>>(`/api/v1/events?${discoverQuery}`).then(
      (page) => ({ ok: true as const, page }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    // "Mine" and "invitations" are each allowed to fail alone: neither is the page, and a broken panel must not
    // take down discovery. Same reasoning as the communities screen.
    api<Page<EventView>>(`/api/v1/events/mine?limit=${PAGE_SIZE}`).catch(() => null),
    api<Page<EventView>>(`/api/v1/events/invitations?limit=${PAGE_SIZE}`).then(
      (page) => ({ page, unavailable: false }),
      (error: unknown) => ({
        page: null,
        // Only transport and temporary upstream failures. A denied or invalid session isn't a failed read
        // we can present as recoverable here.
        unavailable:
          error instanceof TypeError ||
          (error instanceof ApiError && [502, 503, 504].includes(error.status)),
      }),
    ),
  ]);

  // Invitations the viewer has not answered are the only ones worth a separate panel. One they have already
  // answered is already under "Your events", and showing it twice would imply two things to do.
  const unanswered = (invitations.page?.items ?? []).filter(
    (event) => event.viewerRsvp === undefined,
  );

  return (
    <section aria-labelledby="events-heading" className="space-y-24">
      <div className="flex items-center gap-12">
        <h1 id="events-heading" className="text-xl font-bold text-text">
          {t('nav.events')}
        </h1>
        <Link href="/events/new" className="nx-btn-primary ms-auto">
          {t('events.create')}
        </Link>
      </div>

      {/* ------------------------------------------------------------- invitations */}

      {invitations.unavailable ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('events.invitationsUnavailable')}</p>
          <RetryFeedButton label={t('common.retry')} />
        </div>
      ) : unanswered.length > 0 ? (
        <section aria-labelledby="invited-heading" className="space-y-8">
          <h2 id="invited-heading" className="text-base font-semibold text-text">
            {t('events.invitedHeading', { count: unanswered.length })}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {unanswered.map((event) => (
              <li key={event.id}>
                <EventCard event={event} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* ------------------------------------------------------------- mine */}

      <section aria-labelledby="mine-heading" className="space-y-8">
        <h2 id="mine-heading" className="text-base font-semibold text-text">
          {t('events.yourEvents')}
        </h2>
        {!mine ? (
          <div role="alert" className="nx-card p-16">
            <p>{t('events.mineUnavailable')}</p>
            <a href="/events#mine-heading" className="nx-btn-secondary mt-8">
              {t('common.retry')}
            </a>
          </div>
        ) : mine.items.length === 0 ? (
          <p className="nx-card p-16 text-sm text-text-muted">{t('events.mineEmpty')}</p>
        ) : (
          <>
            <ul className="nx-card divide-y divide-border">
              {mine.items.map((event) => (
                <li key={event.id}>
                  <EventCard event={event} />
                </li>
              ))}
            </ul>
            {/*
            No pagination control. `mine.nextCursor` is always null server-side, so a "more" link would render
            once and never work. If somebody hosts or has answered more than 20 events this list is genuinely
            incomplete, and saying so is better than a dead button.
          */}
            {mine.items.length >= PAGE_SIZE ? (
              <p className="text-xs text-text-subtle">
                {t('events.mineTruncated', { count: PAGE_SIZE })}
              </p>
            ) : null}
          </>
        )}
      </section>

      {/* ------------------------------------------------------------- discover */}

      <section aria-labelledby="discover-heading" className="space-y-8">
        <h2 id="discover-heading" className="text-base font-semibold text-text">
          {t('events.happeningSoon')}
        </h2>

        {!discover.ok ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-sm text-text">{t('events.loadError')}</p>
            <Link href="/events" className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </Link>
          </div>
        ) : discover.page.items.length === 0 ? (
          <div className="nx-card p-24 text-center">
            <p className="text-sm font-medium text-text">
              {cursor ? t('events.noMore') : t('events.nothingUpcoming')}
            </p>
            <p className="mt-4 text-xs text-text-muted">
              {cursor
                ? t('events.endReached')
                : /*
                     Both reasons are worth naming. Discovery carries only public events, so an empty list does
                     not mean nobody is hosting anything — it may mean everything upcoming is followers-only or
                     invite-only, which is not something a reader could otherwise guess.
                   */
                  t('events.onlyPublic')}
            </p>
            {cursor ? (
              <Link href="/events" className="nx-btn-secondary mt-16">
                {t('events.backToTop')}
              </Link>
            ) : (
              <Link href="/events/new" className="nx-btn-primary mt-16">
                {t('events.createAnEvent')}
              </Link>
            )}
          </div>
        ) : (
          <>
            <ul className="nx-card divide-y divide-border">
              {discover.page.items.map((event) => (
                <li key={event.id}>
                  <EventCard event={event} />
                </li>
              ))}
            </ul>

            {/*
              End of list is `nextCursor == null`, never a short page — the audience gate drops rows after the
              window is cut, so a full page can still render fewer items than it fetched. The cursor is signed
              and bound to this viewer, so it is passed through untouched.
            */}
            {discover.page.nextCursor ? (
              <nav aria-label={t('events.pagination')} className="flex justify-center">
                <Link
                  href={`/events?cursor=${encodeURIComponent(discover.page.nextCursor)}`}
                  className="nx-btn-secondary"
                >
                  {t('events.moreEvents')}
                </Link>
              </nav>
            ) : null}
          </>
        )}
      </section>
    </section>
  );
}
