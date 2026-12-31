import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { EventView, Page } from '@/lib/types';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';
import type { Translator } from '@/i18n/translate';
import {
  eventPositions,
  eventDateRange,
  eventPanelHref,
  exactEventPage,
  isEventViewerId,
  type EventPositions,
  type EventPanel,
  type EventCursorPosition,
  type EventDateRange,
} from '@/lib/event-list-position';
import { EventPanelRetry } from './EventPanelRetry';
import { EventCard } from './EventCard';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav.events') };
}

const PAGE_SIZE = 20;
type PanelResult =
  | { kind: 'ok'; page: Page<EventView> }
  | { kind: 'invalid' | 'invalidRange' | 'denied' }
  | { kind: 'unavailable'; retryable: boolean };
async function loadPanel(
  panel: EventPanel,
  position: EventCursorPosition,
  viewerId?: string,
  viewerUnavailable = false,
  dates: EventDateRange = { kind: 'absent' },
): Promise<PanelResult> {
  if (panel === 'discover' && dates.kind === 'invalid') return { kind: 'invalidRange' };
  if (!position.valid) return { kind: 'invalid' };
  if (panel !== 'discover' && !viewerId)
    return viewerUnavailable ? { kind: 'unavailable', retryable: true } : { kind: 'denied' };
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (position.value) query.set('cursor', position.value);
  const filtered = panel === 'discover' && dates.kind === 'valid';
  if (filtered) {
    query.set('from', dates.from);
    query.set('through', dates.through);
  }
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  try {
    const result =
      panel === 'mine'
        ? await api<unknown>(`/api/v1/events/mine?${query}`, read)
        : panel === 'invite'
          ? await api<unknown>(`/api/v1/events/invitations?${query}`, read)
          : filtered
            ? await api<unknown>(`/api/v1/events/by-date?${query}`, {
                ...read,
                cache: 'no-store',
                noRetry: true,
              })
            : await api<unknown>(`/api/v1/events?${query}`, read);
    const page = exactEventPage(
      result,
      panel,
      viewerId,
      position.value,
      PAGE_SIZE,
      filtered ? dates : undefined,
    );
    return page ? { kind: 'ok', page } : { kind: 'unavailable', retryable: true };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 400 && error.code === 'INVALID_CURSOR') return { kind: 'invalid' };
      if (filtered && error.status === 400 && error.code === 'VALIDATION_FAILED')
        return { kind: 'invalidRange' };
      if ([401, 403, 404].includes(error.status)) return { kind: 'denied' };
      return {
        kind: 'unavailable',
        retryable: [502, 503, 504].includes(error.status) || (filtered && error.status === 429),
      };
    }
    return { kind: 'unavailable', retryable: error instanceof TypeError };
  }
}
function NAV({
  positions,
  panel,
  next,
  t,
  dates,
}: {
  positions: EventPositions;
  panel: EventPanel;
  next: string | null | undefined;
  t: Translator;
  dates: EventDateRange;
}) {
  const current = positions[panel],
    older = current.valid && current.value !== undefined;
  if (!next && !older) return null;
  const latestLabel =
    panel === 'mine'
      ? 'events.latestMine'
      : panel === 'invite'
        ? 'events.latestInvitations'
        : 'events.backToTop';
  const moreLabel =
    panel === 'mine'
      ? 'events.moreMine'
      : panel === 'invite'
        ? 'events.moreInvitations'
        : 'events.moreEvents';
  return (
    <nav
      aria-label={t(
        panel === 'mine'
          ? 'events.yourEvents'
          : panel === 'invite'
            ? 'events.invitationsHeading'
            : 'events.pagination',
      )}
      className="flex flex-wrap justify-center gap-8"
    >
      {older ? (
        <a href={eventPanelHref(positions, panel, undefined, dates)} className="nx-btn-secondary">
          {t(latestLabel)}
        </a>
      ) : null}
      {next ? (
        <a href={eventPanelHref(positions, panel, next, dates)} className="nx-btn-secondary">
          {t(moreLabel)}
        </a>
      ) : null}
    </nav>
  );
}
function Failure({
  result,
  panel,
  positions,
  t,
  dates,
}: {
  result: Exclude<PanelResult, { kind: 'ok' }>;
  panel: EventPanel;
  positions: EventPositions;
  t: Translator;
  dates: EventDateRange;
}) {
  const denied =
    panel === 'invite'
      ? 'events.invitationsDenied'
      : panel === 'mine'
        ? 'events.mineDenied'
        : 'events.loadError';
  const unavailable =
    panel === 'invite'
      ? 'events.invitationsUnavailable'
      : panel === 'mine'
        ? 'events.mineUnavailable'
        : 'events.loadError';
  return (
    <div role="alert" className="nx-card p-16 space-y-4">
      <p>
        {t(
          result.kind === 'invalidRange'
            ? 'events.dateRangeInvalid'
            : result.kind === 'invalid'
              ? 'events.listCursorInvalid'
              : result.kind === 'denied'
                ? denied
                : unavailable,
        )}
      </p>
      {result.kind === 'invalid' ? (
        <a
          href={eventPanelHref(positions, panel, undefined, dates)}
          className="nx-btn-secondary mt-8"
        >
          {t(
            panel === 'invite'
              ? 'events.latestInvitations'
              : panel === 'mine'
                ? 'events.latestMine'
                : 'events.backToTop',
          )}
        </a>
      ) : result.kind === 'unavailable' && result.retryable ? (
        <EventPanelRetry label={t('common.retry')} />
      ) : null}
    </div>
  );
}

/** Three independently signed positions. The server's continuation remains authoritative even when
 * the visible page is short or every invitation in a page has already been answered. */
export default async function EventsPage({
  searchParams,
}: {
  searchParams: Promise<{
    cursor?: string | string[];
    mineCursor?: string | string[];
    inviteCursor?: string | string[];
    from?: string | string[];
    through?: string | string[];
  }>;
}) {
  const params = await searchParams,
    dates = eventDateRange(params.from, params.through),
    positions = eventPositions(params, dates);
  const [t, viewerResult] = await Promise.all([
    getT(),
    getViewer()
      .then((viewer) => ({ viewer, unavailable: false }))
      .catch(() => ({ viewer: null, unavailable: true })),
  ]);
  const viewer = viewerResult.viewer,
    viewerId =
      viewer?.kind === 'signed-in' && viewer.me.isSelf === true && isEventViewerId(viewer.me.userId)
        ? viewer.me.userId
        : undefined;
  const [discover, mine, invitations] = await Promise.all([
    loadPanel('discover', positions.discover, viewerId, false, dates),
    loadPanel(
      'mine',
      positions.mine,
      viewerId,
      viewerResult.unavailable || (viewer?.kind === 'signed-in' && !viewerId),
    ),
    loadPanel(
      'invite',
      positions.invite,
      viewerId,
      viewerResult.unavailable || (viewer?.kind === 'signed-in' && !viewerId),
    ),
  ]);
  const unanswered =
    invitations.kind === 'ok'
      ? invitations.page.items.filter((event) => event.viewerRsvp == null)
      : [];
  const inviteOlder = positions.invite.valid && positions.invite.value !== undefined;
  const mineOlder = positions.mine.valid && positions.mine.value !== undefined;
  const discoverOlder = positions.discover.valid && positions.discover.value !== undefined;
  const inviteVisible =
    invitations.kind !== 'ok' ||
    unanswered.length > 0 ||
    Boolean(invitations.page.nextCursor) ||
    inviteOlder;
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

      {inviteVisible ? (
        <section aria-labelledby="invited-heading" className="space-y-8">
          <h2 id="invited-heading" className="text-base font-semibold text-text">
            {invitations.kind === 'ok' &&
            unanswered.length > 0 &&
            !invitations.page.nextCursor &&
            !inviteOlder
              ? t('events.invitedHeading', { count: unanswered.length })
              : t('events.invitationsHeading')}
          </h2>
          {invitations.kind !== 'ok' ? (
            <Failure
              result={invitations}
              panel="invite"
              positions={positions}
              t={t}
              dates={dates}
            />
          ) : (
            <>
              {unanswered.length === 0 ? (
                <p className="nx-card p-16 text-sm text-text-muted">
                  {t('events.invitePageEmpty')}
                </p>
              ) : (
                <ul className="nx-card divide-y divide-border">
                  {unanswered.map((event) => (
                    <li key={event.id} data-invited-event-id={event.id}>
                      <EventCard event={event} />
                    </li>
                  ))}
                </ul>
              )}
              <NAV
                positions={positions}
                panel="invite"
                next={invitations.page.nextCursor}
                t={t}
                dates={dates}
              />
            </>
          )}
        </section>
      ) : null}

      <section aria-labelledby="mine-heading" className="space-y-8">
        <h2 id="mine-heading" className="text-base font-semibold text-text">
          {t('events.yourEvents')}
        </h2>
        {mine.kind !== 'ok' ? (
          <Failure result={mine} panel="mine" positions={positions} t={t} dates={dates} />
        ) : (
          <>
            {mine.page.items.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">
                {t(mine.page.nextCursor || mineOlder ? 'events.minePageEmpty' : 'events.mineEmpty')}
              </p>
            ) : (
              <ul className="nx-card divide-y divide-border">
                {mine.page.items.map((event) => (
                  <li key={event.id} data-own-event-id={event.id}>
                    <EventCard event={event} />
                  </li>
                ))}
              </ul>
            )}
            {mine.page.items.length > 0 && (mine.page.nextCursor || mineOlder) ? (
              <p className="text-xs text-text-subtle">
                {t('events.mineTruncated', { count: mine.page.items.length })}
              </p>
            ) : null}
            <NAV
              positions={positions}
              panel="mine"
              next={mine.page.nextCursor}
              t={t}
              dates={dates}
            />
          </>
        )}
      </section>

      <section aria-labelledby="discover-heading" className="space-y-8">
        <h2 id="discover-heading" className="text-base font-semibold text-text">
          {t('events.happeningSoon')}
        </h2>
        <form action="/events#discover-heading" method="get" className="nx-card space-y-8 p-12">
          <p id="event-date-zone" className="text-xs text-text-muted">
            {t('events.dateRangeUtc')}
          </p>
          <div className="flex flex-wrap items-end gap-8">
            <label className="flex min-w-0 flex-1 flex-col gap-4 text-sm">
              {t('events.dateFrom')}
              <input
                type="date"
                name="from"
                required
                min="0001-01-01"
                max="9999-12-31"
                defaultValue={dates.kind !== 'absent' ? dates.from : undefined}
                aria-describedby="event-date-zone"
                className="nx-input w-full"
              />
            </label>
            <label className="flex min-w-0 flex-1 flex-col gap-4 text-sm">
              {t('events.dateThrough')}
              <input
                type="date"
                name="through"
                required
                min="0001-01-01"
                max="9999-12-31"
                defaultValue={dates.kind !== 'absent' ? dates.through : undefined}
                aria-describedby="event-date-zone"
                className="nx-input w-full"
              />
            </label>
            {positions.mine.valid && positions.mine.value ? (
              <input type="hidden" name="mineCursor" value={positions.mine.value} />
            ) : null}
            {positions.invite.valid && positions.invite.value ? (
              <input type="hidden" name="inviteCursor" value={positions.invite.value} />
            ) : null}
            <button type="submit" className="nx-btn-primary">
              {t('events.applyDates')}
            </button>
            {dates.kind !== 'absent' ? (
              <a href={eventPanelHref(positions, 'discover')} className="nx-btn-secondary">
                {t('events.clearDates')}
              </a>
            ) : null}
          </div>
        </form>
        {discover.kind !== 'ok' ? (
          <Failure result={discover} panel="discover" positions={positions} t={t} dates={dates} />
        ) : (
          <>
            {discover.page.items.length === 0 ? (
              <div className="nx-card p-24 text-center">
                <p className="text-sm font-medium text-text">
                  {t(
                    dates.kind === 'valid'
                      ? discover.page.nextCursor
                        ? 'events.datePageEmptyMore'
                        : 'events.datePageEmpty'
                      : discover.page.nextCursor
                        ? 'events.discoverPageEmpty'
                        : discoverOlder
                          ? 'events.noMore'
                          : 'events.nothingUpcoming',
                  )}
                </p>
                {dates.kind === 'absent' && !discover.page.nextCursor ? (
                  <p className="mt-4 text-xs text-text-muted">
                    {t(discoverOlder ? 'events.endReached' : 'events.onlyPublic')}
                  </p>
                ) : null}
                {dates.kind === 'absent' && !discoverOlder && !discover.page.nextCursor ? (
                  <Link href="/events/new" className="nx-btn-primary mt-16">
                    {t('events.createAnEvent')}
                  </Link>
                ) : null}
              </div>
            ) : (
              <ul className="nx-card divide-y divide-border">
                {discover.page.items.map((event) => (
                  <li key={event.id} data-discovery-event-id={event.id}>
                    <EventCard event={event} />
                  </li>
                ))}
              </ul>
            )}
            <NAV
              positions={positions}
              panel="discover"
              next={discover.page.nextCursor}
              t={t}
              dates={dates}
            />
          </>
        )}
      </section>
    </section>
  );
}
