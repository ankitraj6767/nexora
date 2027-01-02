import type { Metadata } from 'next';
import Link from 'next/link';
import { exactCount } from '@/lib/format';
import { AccessNotice, EmptyState, ErrorNote, PageHeader, StatTile } from '@/components/ui';
import { readCommunityList, type QueueCount } from './community-list-read';
import { communityDisplayName } from './[communityId]/presentation-receipt';

export const metadata: Metadata = { title: 'Communities' };

/** Bounded current memberships and the visible queues of communities this actor moderates. */
export default async function CommunitiesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const cursor = (await searchParams).cursor;
  const result = await readCommunityList(cursor);
  if (result.status !== 'ready')
    return (
      <>
        <PageHeader title="Communities" />
        {result.status === 'denied' ? (
          <AccessNotice what="your communities" />
        ) : (
          <ErrorNote
            message={
              result.status === 'invalid'
                ? 'This communities list page is no longer available.'
                : 'Your communities could not be confirmed. Try again.'
            }
          />
        )}
        {result.status !== 'denied' ? (
          <Link href="/communities" className="nx-btn-secondary">
            {cursor ? 'Back to the first page' : 'Try again'}
          </Link>
        ) : null}
      </>
    );
  const { rows, memberOnly, listed, memberSum, nextCursor } = result;
  const waitingLabel = (count: QueueCount) => {
    if (count.status === 'denied') return 'no access';
    if (count.status === 'unavailable') return 'unavailable';
    if (count.status === 'ready')
      return count.more
        ? `${exactCount(count.visible)} visible (bounded)`
        : `${exactCount(count.visible)} visible`;
    return 'unavailable';
  };

  return (
    <>
      <PageHeader
        title="Communities"
        description="Communities you own or moderate, and what is waiting for a decision."
        action={
          <Link href="/communities/new" prefetch={false} className="nx-btn-primary">
            Create community
          </Link>
        }
      />

      <p className="mb-12 text-xs text-text-subtle">
        This page covers up to 50 current memberships returned by the management API. Queue counts
        show only entries available for you to review.
      </p>
      {rows.length === 0 ? (
        <EmptyState
          title="No moderated communities in this list"
          body={
            memberOnly > 0
              ? `The list includes ${memberOnly} member-only communities. Communities you own or moderate appear here.`
              : listed === 0
                ? 'No current memberships were returned on this page. Communities you own or moderate appear here.'
                : 'Communities you own or moderate appear here.'
          }
        />
      ) : (
        <>
          <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
            <StatTile value={rows.length} label="Listed communities you run" />
            <StatTile
              value={memberSum}
              label="Members, summed"
              hint="someone in two of them counts twice"
            />
          </div>
          <div className="nx-card overflow-hidden">
            <table className="nx-table">
              <thead>
                <tr>
                  <th scope="col">Community</th>
                  <th scope="col">Your role</th>
                  <th scope="col">Members</th>
                  <th scope="col">Join requests</th>
                  <th scope="col">Held posts</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ community, requests, pending }) => (
                  <tr key={community.id}>
                    <td>
                      <Link
                        href={`/communities/${community.id}`}
                        className="nx-focusable rounded-sm font-medium text-accent-text underline"
                      >
                        {communityDisplayName(community.name, community.slug)}
                      </Link>
                      <span className="block text-xs text-text-muted">
                        c/{community.slug} · {community.visibility.toLowerCase()}
                        {community.quarantined ? ' · quarantined' : ''}
                      </span>
                    </td>
                    <td>
                      <span className="nx-pill-neutral">{community.viewerRole?.toLowerCase()}</span>
                    </td>
                    <td className="nx-num">{exactCount(community.memberCount)}</td>
                    <td className="nx-num">{waitingLabel(requests)}</td>
                    <td className="nx-num">{waitingLabel(pending)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {memberOnly > 0 ? (
            <p className="mt-12 text-xs text-text-subtle">
              {memberOnly} community(ies) where you are only a member are not listed.
            </p>
          ) : null}
        </>
      )}
      {cursor || nextCursor ? (
        <nav aria-label="Communities pagination" className="mt-16 flex flex-wrap gap-8">
          {cursor ? (
            <Link href="/communities" className="nx-btn-secondary" prefetch={false}>
              Back to the first page
            </Link>
          ) : null}
          {nextCursor ? (
            <Link
              href={`/communities?cursor=${encodeURIComponent(nextCursor)}`}
              className="nx-btn-secondary"
              prefetch={false}
            >
              More communities
            </Link>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
