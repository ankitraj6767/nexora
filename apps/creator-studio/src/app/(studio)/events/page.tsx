import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { exactCount } from '@/lib/format';
import { EVENT_LIMIT, readHostedEvents, validCursor } from './history-read';
export const metadata: Metadata = {
  title: 'Hosted events',
  robots: { index: false, follow: false },
};
const path = '/events';
const UTC = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const visibility = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Invitees only',
  COMMUNITY: 'Community',
};
const status = { SCHEDULED: 'Scheduled', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };
function href(cursor: string) {
  return path + '?' + new URLSearchParams({ cursor }).toString();
}
export default async function HostedEventsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { cursor } = await searchParams;
  const result = await readHostedEvents(cursor);
  return (
    <>
      <PageHeader
        title="Hosted events"
        description="Review personal events you host."
        action={
          result.status === 'ready' ? (
            <Link href="/events/new" prefetch={false} className="nx-btn-primary">
              Create personal event
            </Link>
          ) : undefined
        }
      />
      {result.status === 'ready' ? (
        <>
          <p className="mb-16 text-sm text-text-muted">
            The native events list returns up to {EVENT_LIMIT} events you host or have answered per
            page, latest start first. This view shows only standalone personal events you host.
            Dates shown in UTC. It cannot confirm an earlier unverified creation request.
          </p>
          {result.page.items.length === 0 ? (
            <p className="nx-card p-16 text-sm text-text-muted">
              No personal hosted events on this page.
              {result.page.nextCursor ? ' More may be available on the next page.' : ''}
            </p>
          ) : (
            <ul className="nx-card divide-y divide-border">
              {result.page.items.map((e) => (
                <li key={e.id} className="space-y-8 p-16">
                  <h2 className="break-words text-base font-semibold">
                    {e.title.trim() ? e.title : 'Event'}
                  </h2>
                  <p className="text-sm text-text-muted">
                    {status[e.state]} · {visibility[e.visibility]}
                  </p>
                  <p className="text-sm">
                    Starts <time dateTime={e.startsAt}>{UTC.format(new Date(e.startsAt))} UTC</time>
                  </p>
                  {e.endsAt ? (
                    <p className="text-sm">
                      Ends <time dateTime={e.endsAt}>{UTC.format(new Date(e.endsAt))} UTC</time>
                    </p>
                  ) : null}
                  <p className="text-sm text-text-muted">
                    {exactCount(e.goingCount)} going · {exactCount(e.interestedCount)} interested
                  </p>
                  {e.canEditText ? (
                    <Link
                      href={'/events/' + e.id + '/edit'}
                      prefetch={false}
                      className="nx-btn-secondary"
                    >
                      Edit event text
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <nav aria-label="Hosted events pagination" className="mt-16 flex flex-wrap gap-8">
            {cursor ? (
              <Link href={path} prefetch={false} className="nx-btn-secondary">
                Back to first page
              </Link>
            ) : null}
            {result.page.nextCursor ? (
              <Link
                href={href(result.page.nextCursor)}
                prefetch={false}
                className="nx-btn-secondary"
              >
                More events
              </Link>
            ) : (
              <p className="text-sm text-text-muted">End of the current visible events list.</p>
            )}
          </nav>
        </>
      ) : result.status === 'denied' ? (
        <AccessNotice what="your hosted events" />
      ) : (
        <>
          <ErrorNote
            message={
              result.status === 'invalid'
                ? 'This cursor is no longer valid. Return to the first page.'
                : 'Your hosted events could not be confirmed. Try again.'
            }
          />
          <div className="flex flex-wrap gap-8">
            {result.status === 'unavailable' ? (
              <Link
                href={validCursor(cursor) ? href(cursor) : path}
                prefetch={false}
                className="nx-btn-secondary"
              >
                Retry this page
              </Link>
            ) : null}
            {cursor !== undefined ? (
              <Link href={path} prefetch={false} className="nx-btn-secondary">
                Back to first page
              </Link>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
