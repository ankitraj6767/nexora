import type { Metadata } from 'next';
import Link from 'next/link';
import { deadlineLabel, humanise, severityPill, shortId, timestamp } from '@/lib/format';
import { Panel, NoAccess, Empty, ErrorState } from '../Panel';
import { PendingReviewTable } from './PendingReviewTable';
import { readPendingReviews } from './pending-review';
import { PEEK_LIMIT, readEscalatedCases, readDecisionActivity } from './escalations-read';

export const metadata: Metadata = { title: 'Escalations & decisions' };

/**
 * The senior reviewer's screen: what is waiting on a second approver, what was escalated, and what has
 * recently been decided.
 *
 * <h2>Awaiting confirmation is the panel that has a deadline nobody enforces</h2>
 * Severe decisions wait for a second approver before enforcement. Nothing automatically confirms them,
 * so the queue is the operational record of actions still awaiting review. Reading the list needs
 * `moderation:case:read` and `moderation:decision:create:severe`, with a current primary senior
 * reviewer role. The server excludes the decider, subject, reporter, restricted queues and opted-out
 * case categories before returning this reviewer’s pending list.
 *
 * <h2>Escalated cases are found by peeking, and the panel says so</h2>
 * There is no "escalated cases" endpoint. Escalating moves a case to a more senior queue and sets a flag
 * on it, so this panel peeks every open queue with the server-side `only=ESCALATED` filter (at most
 * {@link PEEK_LIMIT} per queue, the server's page ceiling). A queue with more escalated cases than that
 * shows its first page only, and the panel names the window rather than implying completeness.
 *
 * <h2>The decision history is the audit trail, filtered</h2>
 * This panel intentionally uses the separate audit permission and three exact action names. Created,
 * confirmed and appeal records name their own case/decision/appeal targets; none alone proves
 * that the sanction is currently enforced.
 */
export default async function EscalationsPage() {
  const [pending, escalated, activity] = await Promise.all([
    readPendingReviews(),
    readEscalatedCases(),
    readDecisionActivity(),
  ]);

  return (
    <>
      <h1 className="mb-16 text-xl">Escalations &amp; decisions</h1>

      <Panel
        title="Awaiting a second approver"
        description="Severe decisions awaiting independent approval that are available to your current role. Appeals may still reverse them."
      >
        {pending.status !== 'ready' ? (
          pending.status === 'denied' ? (
            <NoAccess permission="moderation:case:read + moderation:decision:create:severe (current independent senior reviewer)" />
          ) : (
            <ErrorState message="Pending decisions could not be confirmed. Refresh the queue." />
          )
        ) : pending.rows.length === 0 ? (
          <Empty hint="Only pending decisions within your current queue scope, without a conflict of interest or opted-out category, are shown.">
            No pending decisions are available for your review.
          </Empty>
        ) : (
          <PendingReviewTable rows={pending.rows} />
        )}
      </Panel>

      <Panel
        title="Escalated cases"
        description={`Up to ${PEEK_LIMIT} escalated open cases per queue, filtered by the server; there is no escalations endpoint.`}
      >
        {escalated.status === 'denied' ? (
          <NoAccess permission="moderation:queue:read" />
        ) : escalated.status === 'not-visible' ? (
          <ErrorState message="The available queue views are outside your current role. No visible escalations can be confirmed." />
        ) : escalated.status === 'unavailable' ? (
          <ErrorState message="Escalated queue views could not be confirmed. Refresh before relying on them." />
        ) : (
          <>
            {escalated.accessLimited ? (
              <p className="px-16 py-8 text-xs text-text-muted">
                Some queue views are outside your access. Only authorized views are shown.
              </p>
            ) : null}
            {escalated.unavailable ? (
              <ErrorState message="Some queue views could not be confirmed. The visible results may be incomplete." />
            ) : null}
            {escalated.more ? (
              <p className="px-16 py-8 text-xs text-text-muted">
                More escalated cases are available in confirmed queues. Open a queue to continue.
              </p>
            ) : null}
            {escalated.rows.length === 0 ? (
              <Empty hint="Claimed cases are hidden from peeks, so an escalated case somebody is already working does not appear.">
                {escalated.accessLimited || escalated.unavailable
                  ? 'No escalated case was returned by the confirmed queue views.'
                  : 'No escalated case is open in view.'}
              </Empty>
            ) : (
              <table className="nx-table">
                <thead>
                  <tr>
                    <th scope="col">Case</th>
                    <th scope="col">Queue</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Severity</th>
                    <th scope="col">SLA</th>
                  </tr>
                </thead>
                <tbody>
                  {escalated.rows.map((item) => {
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
                        </td>
                        <td>
                          <Link
                            href={`/queues?queue=${encodeURIComponent(item.queueName)}&only=ESCALATED`}
                            className="nx-focusable rounded-sm underline"
                          >
                            {item.queueName}
                          </Link>
                        </td>
                        <td>{humanise(item.reason)}</td>
                        <td>
                          <span className={severityPill(item.severity)}>{item.severity}</span>
                        </td>
                        <td className={deadline.overdue ? 'text-danger' : undefined}>
                          {deadline.label}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )}
      </Panel>

      <Panel
        title="Recent decision activity"
        description="Decisions, confirmations and appeal outcomes, from bounded audit reads. Newest first. A recorded decision is not proof of current enforcement."
      >
        {activity.status === 'denied' ? (
          <NoAccess permission="audit:log:search" />
        ) : activity.status === 'unavailable' ? (
          <ErrorState message="Recent decision audit records could not be confirmed. Refresh before relying on them." />
        ) : (
          <>
            {activity.accessLimited ? (
              <p className="px-16 py-8 text-xs text-text-muted">
                Some audit views are outside your current access.
              </p>
            ) : null}
            {activity.unavailable ? (
              <ErrorState message="Some audit views could not be confirmed. The visible records may be incomplete." />
            ) : null}
            {activity.rows.length === 0 ? (
              <Empty>
                {activity.accessLimited || activity.unavailable
                  ? 'No records were returned by the confirmed audit views.'
                  : 'No recent decision activity was returned.'}
              </Empty>
            ) : (
              <ul className="divide-y divide-border">
                {activity.rows.map((entry) => (
                  <li key={entry.id} className="px-16 py-12 text-sm">
                    <div className="flex flex-wrap items-center gap-8">
                      <code className="rounded-sm bg-surface-sunken px-4 py-2 text-xs">
                        {entry.action}
                      </code>
                      <span className="font-medium text-text">
                        {entry.action === 'moderation.decision.confirmed'
                          ? entry.detail
                          : humanise(entry.detail)}
                      </span>
                      <span className="text-text-muted">
                        by <span title={entry.actorId}>{shortId(entry.actorId)}</span>
                      </span>
                      <time
                        className="ml-auto text-xs text-text-subtle"
                        dateTime={entry.occurredAt}
                      >
                        {timestamp(entry.occurredAt)}
                      </time>
                    </div>
                    <p className="mt-4 text-text-muted">
                      {entry.targetType === 'MODERATION_CASE' ? (
                        <>
                          case{' '}
                          <Link
                            href={`/cases/${entry.targetId}`}
                            className="nx-focusable rounded-sm text-accent-text underline"
                          >
                            {shortId(entry.targetId)}
                          </Link>
                          {' · '}
                        </>
                      ) : (
                        <>
                          {entry.targetType === 'MODERATION_DECISION' ? 'decision' : 'appeal'}{' '}
                          <span title={entry.targetId}>{shortId(entry.targetId)}</span>
                          {' · '}
                        </>
                      )}
                      {entry.targetUserId ? (
                        <>
                          subject{' '}
                          <Link
                            href={`/users/${entry.targetUserId}`}
                            className="nx-focusable rounded-sm text-accent-text underline"
                          >
                            {shortId(entry.targetUserId)}
                          </Link>
                        </>
                      ) : null}
                    </p>
                    {entry.justification ? (
                      <p className="mt-4 text-text">{entry.justification}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Panel>
    </>
  );
}
