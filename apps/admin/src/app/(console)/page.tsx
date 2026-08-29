import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { exactCount, timestamp, humanise, accountStatePill } from '@/lib/format';
import type { AccountState, DashboardOverview, QueueSummary } from '@/lib/types';
import { Panel, NoAccess, Empty, Stat } from './Panel';

export const metadata: Metadata = { title: 'Overview' };

/**
 * The operations overview.
 *
 * Two independently-permissioned panels: the account figures need `analytics:dashboard:read` (every
 * staff role has it) and the queue depths need `moderation:queue:read` (only the moderation ladder).
 * `apiOrForbidden` is what lets an `ANALYST` see the first and a per-panel notice for the second,
 * rather than a page that fails entirely because one call was refused.
 *
 * <h2>The caveats are rendered, not hidden in a tooltip</h2>
 * The server returns a `caveats` array saying what each figure does and does not measure — that
 * "active" means an authenticated request rather than engagement, and that content and moderation
 * volumes are absent because no rollup worker writes them. Those go on the page. A number on a
 * dashboard acquires authority it has not earned the moment somebody quotes it in a meeting, and the
 * only reliable place to prevent that is next to the number.
 */
export default async function OverviewPage() {
  const [overview, queues] = await Promise.all([
    apiOrForbidden<DashboardOverview>('/api/v1/admin/dashboard'),
    apiOrForbidden<QueueSummary[]>('/api/v1/moderation/queues'),
  ]);

  return (
    <>
      <h1 className="mb-16 text-xl">Overview</h1>

      <Panel
        title="Accounts"
        description={
          overview ? `Computed ${timestamp(overview.computedAt)}` : 'Platform account figures'
        }
      >
        {overview === null ? (
          <NoAccess permission="analytics:dashboard:read" />
        ) : (
          <div className="p-16">
            <div className="grid gap-12 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Total accounts" value={exactCount(overview.totalAccounts)} />
              <Stat
                label="New, 24h"
                value={exactCount(overview.registeredLast24h)}
                hint={`${exactCount(overview.registeredLast7d)} in 7 days`}
              />
              <Stat
                label="Active, 24h"
                value={exactCount(overview.activeLast24h)}
                hint="made a request, not engagement"
              />
              <Stat label="Staff accounts" value={exactCount(overview.staffAccounts)} />
            </div>

            <h3 className="mb-8 mt-24 text-sm font-semibold text-text">By state</h3>
            <ul className="flex flex-wrap gap-8">
              {(Object.keys(overview.accountsByState) as AccountState[])
                // Sorted by count, descending. ACTIVE dominates, so alphabetical order buries the
                // states somebody is actually scanning for.
                .sort((a, b) => overview.accountsByState[b] - overview.accountsByState[a])
                .map((state) => (
                  <li key={state} className="flex items-center gap-8">
                    <span className={accountStatePill(state)}>{humanise(state)}</span>
                    <span className="nx-num text-sm text-text">
                      {exactCount(overview.accountsByState[state])}
                    </span>
                  </li>
                ))}
            </ul>

            {overview.caveats.length > 0 ? (
              <div className="mt-24 rounded-md border border-border bg-surface-sunken p-12">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  What these numbers mean
                </h3>
                <ul className="mt-8 space-y-4 text-xs text-text-muted">
                  {overview.caveats.map((caveat) => (
                    <li key={caveat}>— {caveat}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </Panel>

      <Panel
        title="Moderation queues"
        description="Depth, and how many have passed their SLA"
        action={
          queues !== null ? (
            <Link href="/queues" className="nx-btn-secondary">
              Open queues
            </Link>
          ) : null
        }
      >
        {queues === null ? (
          <NoAccess permission="moderation:queue:read" />
        ) : queues.length === 0 ? (
          <Empty hint="A queue with no open cases does not appear here.">Nothing is queued.</Empty>
        ) : (
          <table className="nx-table">
            <thead>
              <tr>
                <th scope="col">Queue</th>
                <th scope="col">Open</th>
                <th scope="col">Overdue</th>
                <th scope="col">Hourly ceiling</th>
              </tr>
            </thead>
            <tbody>
              {queues
                .slice()
                .sort((a, b) => b.overdue - a.overdue || b.depth - a.depth)
                .map((queue) => (
                  <tr key={queue.queueName}>
                    <td>
                      <Link
                        href={`/queues?queue=${encodeURIComponent(queue.queueName)}`}
                        className="nx-focusable rounded-sm font-medium text-accent-text underline"
                      >
                        {queue.queueName}
                      </Link>
                    </td>
                    <td className="nx-num">{exactCount(queue.depth)}</td>
                    <td>
                      {queue.overdue > 0 ? (
                        <span className="nx-pill-danger">{exactCount(queue.overdue)} overdue</span>
                      ) : (
                        <span className="nx-pill-success">none</span>
                      )}
                    </td>
                    <td className="nx-num">{exactCount(queue.hourlyCeiling)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
