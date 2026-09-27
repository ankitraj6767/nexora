import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { exactCount } from '@/lib/format';
import { AccessNotice, EmptyState, PageHeader, StatTile } from '@/components/ui';
import type { CommunityView, JoinRequestView, Page, PostView } from '@/lib/types';

export const metadata: Metadata = { title: 'Communities' };

/** Both moderation queues cap a page at 50; asking for more returns 50. */
const QUEUE_LIMIT = 50;

/**
 * The communities this creator runs.
 *
 * <h2>Owned and moderated only</h2>
 * `GET /communities/mine` returns every community the account is a member of, with the caller's role on
 * each. This screen keeps those where the role is `OWNER` or `MODERATOR` — the ones there is something to
 * *manage* — and says how many plain memberships it left out, so a creator who expected a community here
 * can tell "not a moderator of it" from "missing".
 *
 * <h2>The waiting counts are read, not estimated</h2>
 * Each row reads the join-request queue and the held-post queue for that community. Both are capped at
 * {@link QUEUE_LIMIT} a page, so a full page is shown as "50+" rather than as 50 — the difference between
 * "fifty people are waiting" and "at least fifty" is what decides whether a moderator sets an afternoon
 * aside.
 *
 * <h2>Managed here rather than linked out</h2>
 * The studio has no configured base URL for the public web app, so rather than invent one, the
 * moderation screens are built in-studio against the same endpoints the web app uses.
 */
export default async function CommunitiesPage() {
  const mine = await apiOrForbidden<Page<CommunityView>>('/api/v1/communities/mine?limit=50');

  if (mine === null) {
    return (
      <>
        <PageHeader title="Communities" />
        <AccessNotice what="your communities" />
      </>
    );
  }

  const moderated = mine.items.filter(
    (community) => community.viewerRole === 'OWNER' || community.viewerRole === 'MODERATOR',
  );
  const memberOnly = mine.items.length - moderated.length;

  const rows = await Promise.all(
    moderated.map(async (community) => {
      const [requests, pending] = await Promise.all([
        apiOrForbidden<Page<JoinRequestView>>(
          `/api/v1/communities/${encodeURIComponent(community.id)}/join-requests?limit=${QUEUE_LIMIT}`,
        ),
        apiOrForbidden<PostView[]>(
          `/api/v1/posts/community/${encodeURIComponent(community.id)}/pending?limit=${QUEUE_LIMIT}`,
        ),
      ]);
      return { community, requests, pending };
    }),
  );

  const waitingLabel = (count: number | undefined, full: boolean) =>
    count === undefined ? '—' : full ? `${exactCount(count)}+` : exactCount(count);

  return (
    <>
      <PageHeader
        title="Communities"
        description="Communities you own or moderate, and what is waiting for a decision."
      />

      {moderated.length === 0 ? (
        <EmptyState
          title="You don't moderate any communities"
          body={
            memberOnly > 0
              ? `You're a member of ${memberOnly} community(ies), but not a moderator or owner of any. Communities you create, or are made a moderator of, appear here.`
              : 'Communities you create, or are made a moderator of, appear here.'
          }
        />
      ) : (
        <>
          <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
            <StatTile value={moderated.length} label="Communities you run" />
            <StatTile
              value={moderated.reduce((sum, row) => sum + row.memberCount, 0)}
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
                        {community.name}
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
                    <td className="nx-num">
                      {requests === null
                        ? 'no access'
                        : community.approvalRequired || requests.items.length > 0
                          ? waitingLabel(requests.items.length, Boolean(requests.nextCursor))
                          : 'open to join'}
                    </td>
                    <td className="nx-num">
                      {pending === null
                        ? 'no access'
                        : community.postApprovalRequired || pending.length > 0
                          ? waitingLabel(pending.length, pending.length >= QUEUE_LIMIT)
                          : 'not held'}
                    </td>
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
    </>
  );
}
