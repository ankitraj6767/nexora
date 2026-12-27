import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortId, timestamp } from '@/lib/format';
import { queryOf } from '@/lib/read';
import { duplicateFilters, readClusters, readMembers, WINDOWS } from './duplicate-read';
import { Empty, Panel, ReadFailure } from '../Panel';

export const metadata: Metadata = { title: 'Duplicate clusters' };

const link = 'nx-focusable rounded-sm text-accent-text underline';

/**
 * Near-duplicate clusters: the same post body (by SimHash) from several different accounts in a recent window.
 *
 * <h2>Evidence, not a verdict</h2>
 * The most duplicated bodies are innocent — greetings, congratulations, a shared quote — which is why the write
 * path refuses nothing and why this page opens no case by itself. It turns forty accounts posting one text into
 * one row, so a reviewer can tell a campaign from a coincidence. Opening a case on a member goes through the
 * content lookup, which asks for a justification and is audited; this page shows ids, counts and times only.
 *
 * Every listing here is itself written to the audit trail (`moderation.duplicates.listed`), like the report browser.
 */
export default async function DuplicatesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = duplicateFilters(await searchParams);
  if (!filters)
    return (
      <>
        <h1 className="mb-4 text-xl">Duplicate clusters</h1>
        <p role="alert" className="mb-16 text-sm text-danger">
          The selected cluster or filters are invalid. No cluster information was requested.
        </p>
        <Link href="/duplicates" prefetch={false} className={link}>
          Review default filters
        </Link>
      </>
    );
  const { windowHours, minAuthors, simhash } = filters;
  const [clusters, members] = await Promise.all([
    readClusters(filters),
    simhash ? readMembers(filters) : null,
  ]);

  const here = (extra: Record<string, string | undefined>) =>
    `/duplicates${queryOf({ windowHours: String(windowHours), minAuthors: String(minAuthors), ...extra })}`;

  return (
    <>
      <h1 className="mb-4 text-xl">Duplicate clusters</h1>
      <p className="mb-16 max-w-prose text-sm text-text-muted">
        Posts with matching text fingerprints from several different accounts in a recent window. A
        cluster is a reason to look, not a finding: common greetings cluster too.
      </p>

      <Panel title="Filter" description="Windows are measured back from now.">
        <form method="GET" className="flex flex-wrap items-end gap-8 p-16">
          <div>
            <label htmlFor="windowHours" className="nx-label">
              Window
            </label>
            <select
              id="windowHours"
              name="windowHours"
              className="nx-input"
              defaultValue={String(windowHours)}
            >
              {WINDOWS.map((hours) => (
                <option key={hours} value={hours}>
                  {hours < 24 ? `${hours} hours` : `${hours / 24} day${hours === 24 ? '' : 's'}`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="minAuthors" className="nx-label">
              At least this many accounts
            </label>
            <input
              id="minAuthors"
              name="minAuthors"
              type="number"
              min={2}
              max={1000}
              className="nx-input w-[120px]"
              defaultValue={minAuthors}
            />
          </div>
          <button type="submit" className="nx-btn-secondary">
            Apply
          </button>
        </form>
      </Panel>

      {members ? (
        <Panel
          title={`Cluster ${simhash ?? ''}`}
          description="Newest first. Open a post in the content lookup to read it or open a case."
          action={
            <Link href={here({})} prefetch={false} className="nx-btn-ghost px-12">
              Close
            </Link>
          }
        >
          {members.status !== 'ok' ? (
            <ReadFailure result={members} permission="moderation:case:read" />
          ) : members.data.members.length === 0 ? (
            <Empty>
              No posts were returned for this cluster since {timestamp(members.data.since)}.
            </Empty>
          ) : (
            <>
              <p className="px-16 pt-12 text-sm text-text-muted">
                Showing {members.data.members.length} of up to 100 posts, from{' '}
                {members.data.distinctAuthors} distinct accounts in these returned posts. Since{' '}
                {timestamp(members.data.since)}. Not a cluster-wide total.
              </p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-text-muted">
                    <th scope="col" className="px-16 py-8 font-medium">
                      Posted
                    </th>
                    <th scope="col" className="px-16 py-8 font-medium">
                      Post
                    </th>
                    <th scope="col" className="px-16 py-8 font-medium">
                      Account
                    </th>
                    <th scope="col" className="px-16 py-8 font-medium">
                      State
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {members.data.members.map((member) => (
                    <tr key={member.postId}>
                      <td className="px-16 py-8 text-text-muted">{timestamp(member.createdAt)}</td>
                      <td className="px-16 py-8 font-mono">
                        <Link
                          href={`/content${queryOf({ targetType: 'POST', targetId: member.postId })}`}
                          prefetch={false}
                          className={link}
                        >
                          {shortId(member.postId)}
                        </Link>
                      </td>
                      <td className="px-16 py-8 font-mono">
                        <Link href={`/users/${member.authorId}`} prefetch={false} className={link}>
                          {shortId(member.authorId)}
                        </Link>
                      </td>
                      <td className="px-16 py-8">
                        {member.deleted ? 'Deleted by author' : humanise(member.state)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Panel>
      ) : null}

      <Panel
        title="Clusters"
        description="Up to 50 clusters, largest first by distinct accounts, then most recent. The member view uses a separate current read."
      >
        {clusters.status !== 'ok' ? (
          <ReadFailure result={clusters} permission="moderation:case:read" />
        ) : clusters.data.clusters.length === 0 ? (
          <Empty hint="Try a longer window or a lower account threshold.">
            No clusters with at least {minAuthors} different accounts were returned since{' '}
            {timestamp(clusters.data.since)}.
          </Empty>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-text-muted">
                <th scope="col" className="px-16 py-8 font-medium">
                  Accounts
                </th>
                <th scope="col" className="px-16 py-8 font-medium">
                  Posts
                </th>
                <th scope="col" className="px-16 py-8 font-medium">
                  First seen
                </th>
                <th scope="col" className="px-16 py-8 font-medium">
                  Last seen
                </th>
                <th scope="col" className="px-16 py-8 font-medium">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {clusters.data.clusters.map((cluster) => (
                <tr
                  key={cluster.simhash}
                  aria-current={cluster.simhash === simhash ? 'true' : undefined}
                  className={cluster.simhash === simhash ? 'bg-surface-sunken' : undefined}
                >
                  <td className="px-16 py-8 font-semibold">{cluster.distinctAuthors}</td>
                  <td className="px-16 py-8">{cluster.posts}</td>
                  <td className="px-16 py-8 text-text-muted">{timestamp(cluster.firstSeenAt)}</td>
                  <td className="px-16 py-8 text-text-muted">{timestamp(cluster.lastSeenAt)}</td>
                  <td className="px-16 py-8 text-right">
                    <Link
                      href={here({ simhash: cluster.simhash })}
                      prefetch={false}
                      className={link}
                    >
                      View posts
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
