import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { exactCount } from '@/lib/format';
import { EVENT_LIMIT, readCommunityEvents } from './events-read';

export const metadata: Metadata = {
  title: 'Community events',
  robots: { index: false, follow: false },
};
const UTC = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const VISIBILITY_LABEL = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  COMMUNITY: 'Community',
  PRIVATE: 'Invitees only',
};
export default async function CommunityEventsPage({
  params,
}: {
  params: Promise<{ communityId: string }>;
}) {
  const { communityId } = await params;
  const result = await readCommunityEvents(communityId);
  if (result.status === 'missing') notFound();
  if (result.status !== 'ready')
    return (
      <>
        <PageHeader title="Community events" />
        {result.status === 'denied' ? (
          <AccessNotice what="community events" />
        ) : (
          <ErrorNote message="The community events could not be confirmed. Try again." />
        )}
        <div className="flex flex-wrap gap-8">
          {result.status === 'unavailable' ? (
            <Link
              href={`/communities/${encodeURIComponent(communityId)}/events`}
              prefetch={false}
              className="nx-btn-secondary"
            >
              Retry current community
            </Link>
          ) : null}
          <Link href="/communities" prefetch={false} className="nx-btn-secondary">
            All communities
          </Link>
        </div>
      </>
    );
  return (
    <>
      <PageHeader
        title="Upcoming events"
        description={result.name}
        action={
          <Link
            href={`/communities/${encodeURIComponent(result.communityId)}`}
            prefetch={false}
            className="nx-btn-secondary"
          >
            Back to moderation
          </Link>
        }
      />
      <p className="mb-12 text-sm text-text-muted">
        Events visible to you in the community’s bounded upcoming list (up to {EVENT_LIMIT}{' '}
        candidates before visibility checks), soonest first. This is not a complete event inventory
        or a host management list. All times shown in UTC.
      </p>
      {result.events.length === 0 ? (
        <p className="nx-card p-16 text-sm text-text-muted">
          No upcoming events are visible to you in this list.
        </p>
      ) : (
        <ul className="nx-card divide-y divide-border">
          {result.events.map((event) => (
            <li key={event.id} className="space-y-8 p-16">
              <h2 className="break-words text-base font-semibold">
                {event.title.trim() ? event.title : 'Event'}
              </h2>
              <p className="text-xs text-text-muted">{VISIBILITY_LABEL[event.visibility]}</p>
              <p className="text-sm">
                <span>Starts </span>
                <time dateTime={event.startsAt}>{UTC.format(new Date(event.startsAt))} UTC</time>
              </p>
              {event.endsAt ? (
                <p className="text-sm">
                  <span>Ends </span>
                  <time dateTime={event.endsAt}>{UTC.format(new Date(event.endsAt))} UTC</time>
                </p>
              ) : null}
              <p className="text-sm text-text-muted">
                {exactCount(event.goingCount)} going · {exactCount(event.interestedCount)}{' '}
                interested
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
