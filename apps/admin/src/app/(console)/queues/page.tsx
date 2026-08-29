import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { deadlineLabel, exactCount, humanise, severityPill, shortId } from '@/lib/format';
import type { CaseSummary, QueueSummary } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';
import { ClaimButton } from './ClaimButton';

export const metadata: Metadata = { title: 'Moderation queues' };

/**
 * The moderation queues, and the cases in one of them.
 *
 * <h2>Peek and claim are separate, and both are offered</h2>
 * `GET /queues/{name}/cases` reads without claiming; `POST /queues/{name}/claim` takes the next case.
 * Both are exposed because they answer different questions: a lead checking whether a queue is backing
 * up must not have to claim a case to look, and a reviewer working through it must not have to pick from
 * a list.
 *
 * Picking from a list is in fact deliberately *not* offered. The queue is ordered by priority and SLA on
 * the server, and letting a reviewer choose is how the unpleasant cases stay at the bottom — which is
 * precisely what a triage score exists to prevent.
 *
 * <h2>Cases this reviewer already holds come first</h2>
 * A claimed case is invisible in the queue (`SKIP_LOCKED`), so without `GET /cases/mine` a reviewer who
 * navigated away has no way back to the case still locked to them, and it sits until the reaper runs.
 */
export default async function QueuesPage({
  searchParams,
}: {
  searchParams: Promise<{ queue?: string }>;
}) {
  const { queue: selectedQueue } = await searchParams;

  const [queues, mine, cases] = await Promise.all([
    apiOrForbidden<QueueSummary[]>('/api/v1/moderation/queues'),
    apiOrForbidden<CaseSummary[]>('/api/v1/moderation/cases/mine'),
    selectedQueue
      ? apiOrForbidden<CaseSummary[]>(
          `/api/v1/moderation/queues/${encodeURIComponent(selectedQueue)}/cases?limit=25`,
        )
      : Promise.resolve<CaseSummary[] | null>([]),
  ]);

  return (
    <>
      <h1 className="mb-16 text-xl">Moderation queues</h1>

      {mine && mine.length > 0 ? (
        <Panel
          title="Assigned to you"
          description="Claimed cases are hidden from the queue, so they are only reachable from here."
        >
          <CaseTable cases={mine} />
        </Panel>
      ) : null}

      <Panel title="Queues" description="Ordered by overdue count, then depth.">
        {queues === null ? (
          <NoAccess permission="moderation:queue:read" />
        ) : queues.length === 0 ? (
          <Empty hint="Queues with no open cases are not listed.">Nothing is queued.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {queues
              .slice()
              .sort((a, b) => b.overdue - a.overdue || b.depth - a.depth)
              .map((queue) => (
                <li
                  key={queue.queueName}
                  className="flex flex-wrap items-center gap-12 px-16 py-12"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/queues?queue=${encodeURIComponent(queue.queueName)}`}
                      className="nx-focusable rounded-sm font-medium text-text underline"
                    >
                      {queue.queueName}
                    </Link>
                    <p className="mt-2 text-sm text-text-muted">
                      <span className="nx-num">{exactCount(queue.depth)}</span> open
                      {queue.overdue > 0 ? (
                        <>
                          {' · '}
                          <span className="text-danger">
                            <span className="nx-num">{exactCount(queue.overdue)}</span> past SLA
                          </span>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div className="ml-auto">
                    <ClaimButton queueName={queue.queueName} depth={queue.depth} />
                  </div>
                </li>
              ))}
          </ul>
        )}
      </Panel>

      {selectedQueue ? (
        <Panel
          title={`${selectedQueue} — open cases`}
          description="Read-only. Use Claim next to take the highest-priority case; picking from a list defeats the triage order."
        >
          {cases === null ? (
            <NoAccess permission="moderation:queue:read" />
          ) : cases.length === 0 ? (
            <Empty hint="Cases already claimed by another reviewer are not shown.">
              This queue has nothing open.
            </Empty>
          ) : (
            <CaseTable cases={cases} />
          )}
        </Panel>
      ) : null}
    </>
  );
}

function CaseTable({ cases }: { cases: CaseSummary[] }) {
  return (
    <table className="nx-table">
      <thead>
        <tr>
          <th scope="col">Case</th>
          <th scope="col">Reason</th>
          <th scope="col">Severity</th>
          <th scope="col">Reporters</th>
          <th scope="col">SLA</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {cases.map((item) => {
          const deadline = deadlineLabel(item.slaDeadline);
          return (
            <tr key={item.caseId}>
              <td>
                <Link
                  href={`/cases/${item.caseId}`}
                  title={item.caseId}
                  className="nx-focusable rounded-sm font-medium text-accent-text underline"
                >
                  {shortId(item.caseId)}
                </Link>
                {item.escalated ? <span className="nx-pill-danger ml-8">escalated</span> : null}
              </td>
              <td>{humanise(item.reason)}</td>
              <td>
                <span className={severityPill(item.severity)}>{item.severity}</span>
              </td>
              {/*
                Distinct reporters, not report count. One person reporting ten times is a complaint;
                ten people reporting once is a pattern, and the server only ever exposes the second.
              */}
              <td className="nx-num">{exactCount(item.distinctReporters)}</td>
              <td className={deadline.overdue ? 'text-danger' : undefined}>{deadline.label}</td>
              <td>{humanise(item.status)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
