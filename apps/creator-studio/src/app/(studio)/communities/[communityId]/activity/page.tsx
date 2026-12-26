import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { shortDate, shortDateTime } from '@/lib/format';
import { readActivity, activityHref, logBoundary, olderLog } from './activity-read';
export const metadata: Metadata = {
  title: 'Community members and activity',
  robots: { index: false, follow: false },
};
function humanise(value: string) {
  return value.toLowerCase().replace(/_/g, ' ');
}
export default async function CommunityActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{
    rosterCursor?: string | string[];
    before?: string | string[];
    beforeId?: string | string[];
  }>;
}) {
  const [{ communityId }, { rosterCursor, before, beforeId }] = await Promise.all([
    params,
    searchParams,
  ]);
  const result = await readActivity(communityId, rosterCursor, before, beforeId);
  if (result.status === 'missing') notFound();
  if (result.status !== 'ready')
    return (
      <>
        <PageHeader title="Community members and activity" />
        {result.status === 'denied' ? (
          <AccessNotice what="community moderation activity" />
        ) : (
          <ErrorNote message="Community activity could not be confirmed. Try again." />
        )}
        <Link href="/communities" className="nx-btn-secondary">
          All communities
        </Link>
      </>
    );
  const boundary = logBoundary(before, beforeId);
  const { name } = result;
  const id = result.communityId;
  const log = result.log.status === 'ready' ? result.log.value : null;
  const roster = result.roster.status === 'ready' ? result.roster.value : null;
  const older = log ? olderLog(log) : null;
  return (
    <>
      <PageHeader
        title="Members and activity"
        description={name}
        action={
          <Link href={`/communities/${encodeURIComponent(id)}`} className="nx-btn-secondary">
            Back to moderation
          </Link>
        }
      />
      <section className="mb-24" aria-labelledby="roster-title">
        <h2 id="roster-title" className="mb-8 text-sm font-semibold uppercase tracking-wide">
          Visible members
        </h2>
        {result.roster.status === 'unavailable' ? (
          <div className="space-y-8">
            <ErrorNote message="The member roster could not be confirmed." />
            <Link href={activityHref(id, undefined, boundary)} className="nx-btn-secondary">
              {rosterCursor != null ? 'Back to newest members' : 'Try again'}
            </Link>
          </div>
        ) : roster === null ? (
          <AccessNotice what="this community’s member roster" />
        ) : roster.items.length === 0 ? (
          <p className="nx-card p-12 text-sm text-text-muted">
            No members are available on this page.
          </p>
        ) : (
          <ul className="nx-card divide-y divide-border">
            {roster.items.map((row) => (
              <li key={row.userId} className="p-12">
                <p className="font-medium">
                  {row.displayName ?? (row.handle ? '@' + row.handle : 'Account')}
                </p>
                {row.handle && row.displayName ? (
                  <p className="text-sm text-text-muted">@{row.handle}</p>
                ) : null}
                <p className="text-xs text-text-muted">
                  {humanise(row.role)} · joined{' '}
                  <time dateTime={row.joinedAt}>{shortDate(row.joinedAt)}</time>
                </p>
              </li>
            ))}
          </ul>
        )}
        {roster && (rosterCursor != null || roster.nextCursor) ? (
          <nav aria-label="Member pages" className="mt-8 flex gap-8">
            {rosterCursor != null ? (
              <Link href={activityHref(id, undefined, boundary)} className="nx-btn-secondary">
                Back to newest members
              </Link>
            ) : null}
            {roster.nextCursor ? (
              <Link
                href={activityHref(id, roster.nextCursor, boundary)}
                className="nx-btn-secondary"
              >
                Older members
              </Link>
            ) : null}
          </nav>
        ) : null}
        <p className="mt-4 text-xs text-text-muted">
          Only member information available to your current session is shown. This is a read-only
          roster.
        </p>
      </section>
      <section aria-labelledby="log-title">
        <h2 id="log-title" className="mb-8 text-sm font-semibold uppercase tracking-wide">
          Community moderation log
        </h2>
        <p className="mb-12 text-xs text-text-muted">
          A record of actions available to community moderators. It is not the platform audit trail,
          is not a complete history of every action, and is not evidence that enforcement was
          applied. Notes are for moderators, not members.
        </p>
        {result.log.status === 'unavailable' ? (
          <div className="space-y-8">
            <ErrorNote message="The moderation log could not be confirmed." />
            <Link href={activityHref(id, rosterCursor, null)} className="nx-btn-secondary">
              {before != null || beforeId != null ? 'Back to newest activity' : 'Try again'}
            </Link>
          </div>
        ) : log === null ? (
          <AccessNotice what="this community’s moderation log" />
        ) : log.length === 0 ? (
          <p className="nx-card p-12 text-sm text-text-muted">
            No recorded activity is available on this page.
          </p>
        ) : (
          <ul className="nx-card divide-y divide-border">
            {log.map((row) => (
              <li key={row.id} className="p-12 space-y-4">
                <p className="font-medium">
                  {humanise(row.action)} ·{' '}
                  <time dateTime={row.createdAt}>{shortDateTime(row.createdAt)}</time>
                </p>
                <p className="break-words text-xs text-text-muted">
                  Actor account ID: {row.actorId}
                </p>
                <p className="break-words text-xs text-text-muted">
                  {row.targetType && row.targetId
                    ? `Target ${humanise(row.targetType)}: ${row.targetId}`
                    : 'Target not recorded.'}
                </p>
                {row.reason ? (
                  <p className="whitespace-pre-wrap break-words text-sm text-text">
                    Moderator note: {row.reason}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {log && (boundary || older) ? (
          <nav aria-label="Moderation log pages" className="mt-8 flex gap-8">
            {boundary ? (
              <Link href={activityHref(id, rosterCursor, null)} className="nx-btn-secondary">
                Back to newest activity
              </Link>
            ) : null}
            {older ? (
              <Link href={activityHref(id, rosterCursor, older)} className="nx-btn-secondary">
                Older activity
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </>
  );
}
