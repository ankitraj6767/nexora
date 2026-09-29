import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import {
  deadlineLabel,
  humanise,
  relativeTime,
  severityPill,
  shortId,
  timestamp,
} from '@/lib/format';
import type { AuditEntry, CaseSummary, Page, PendingDecision, QueueSummary } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';
import { ConfirmDecision } from './ConfirmDecision';

export const metadata: Metadata = { title: 'Escalations & decisions' };

/** The server's ceiling on a queue peek. */
const PEEK_LIMIT = 50;

/** The audit actions that make up the enforcement record, newest first when merged. */
const DECISION_ACTIONS = [
  'moderation.decision.created',
  'moderation.decision.confirmed',
  'moderation.appeal.decided',
] as const;

/**
 * The senior reviewer's screen: what is waiting on a second approver, what was escalated, and what has
 * recently been decided.
 *
 * <h2>Awaiting confirmation is the panel that has a deadline nobody enforces</h2>
 * A severe decision applies immediately and waits for a second approver. Nothing expires it and nothing
 * pages anybody, so without a screen that lists them they sit unconfirmed indefinitely — which is the
 * two-person control quietly becoming a one-person one. Reading the list needs `moderation:case:read`;
 * confirming needs `moderation:decision:create:severe`, and the server additionally refuses the decider
 * and the subject.
 *
 * <h2>Escalated cases are found by peeking, and the panel says so</h2>
 * There is no "escalated cases" endpoint. Escalating moves a case to a more senior queue and sets a flag
 * on it, so this panel peeks every open queue with the server-side `only=ESCALATED` filter (at most
 * {@link PEEK_LIMIT} per queue, the server's page ceiling). A queue with more escalated cases than that
 * shows its first page only, and the panel names the window rather than implying completeness.
 *
 * <h2>The decision history is the audit trail, filtered</h2>
 * There is no decisions-list endpoint either. `moderation.decision.created`, `.confirmed` and
 * `moderation.appeal.decided` are written for every enforcement action with the subject as
 * `targetUserId` and the case as `targetId`, so they are exactly the record wanted — behind
 * `audit:log:search`, which `MODERATOR` deliberately does not hold.
 */
export default async function EscalationsPage() {
  const [pending, queues, ...history] = await Promise.all([
    apiOrForbidden<PendingDecision[]>(
      '/api/v1/moderation/decisions/awaiting-confirmation?limit=50',
    ),
    apiOrForbidden<QueueSummary[]>('/api/v1/moderation/queues'),
    ...DECISION_ACTIONS.map((action) =>
      apiOrForbidden<AuditEntry[]>(
        `/api/v1/admin/audit?action=${encodeURIComponent(action)}&limit=20`,
      ),
    ),
  ]);

  // `only=ESCALATED` is applied by the server across the whole queue, so each peek is the first
  // PEEK_LIMIT escalated cases in claim order rather than the escalated ones among the first PEEK_LIMIT.
  const peeks =
    queues === null
      ? null
      : await Promise.all(
          queues.map((queue) =>
            apiOrForbidden<Page<CaseSummary>>(
              `/api/v1/moderation/queues/${encodeURIComponent(queue.queueName)}/cases?only=ESCALATED&limit=${PEEK_LIMIT}`,
            ),
          ),
        );
  const escalated = peeks === null ? null : peeks.flatMap((peek) => peek?.items ?? []);

  const historyRefused = history.some((entries) => entries === null);
  const decisions = historyRefused
    ? null
    : history
        .flatMap((entries) => entries ?? [])
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .slice(0, 30);

  return (
    <>
      <h1 className="mb-16 text-xl">Escalations &amp; decisions</h1>

      <Panel
        title="Awaiting a second approver"
        description="Severe decisions are already in effect. Confirming makes them final."
      >
        {pending === null ? (
          <NoAccess permission="moderation:case:read" />
        ) : pending.length === 0 ? (
          <Empty hint="Suspensions and bans wait here until a senior reviewer who did not make them confirms.">
            Nothing is waiting for confirmation.
          </Empty>
        ) : (
          <table className="nx-table">
            <thead>
              <tr>
                <th scope="col">Decision</th>
                <th scope="col">Action</th>
                <th scope="col">Rule cited</th>
                <th scope="col">Case</th>
                <th scope="col">Waiting</th>
                <th scope="col">
                  <span className="sr-only">Confirm</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {pending.map((decision) => (
                <tr key={decision.decisionId}>
                  <td title={decision.decisionId} className="nx-num">
                    {shortId(decision.decisionId)}
                  </td>
                  <td>
                    <span className="nx-pill-danger">{humanise(decision.action)}</span>
                  </td>
                  <td>
                    <code className="text-xs">{decision.policyRule}</code>
                  </td>
                  <td>
                    <Link
                      href={`/cases/${decision.caseId}`}
                      title={decision.caseId}
                      className="nx-focusable rounded-sm font-medium text-accent-text underline"
                    >
                      {shortId(decision.caseId)}
                    </Link>
                  </td>
                  <td title={timestamp(decision.createdAt)}>{relativeTime(decision.createdAt)}</td>
                  <td className="text-right">
                    <ConfirmDecision
                      decisionId={decision.decisionId}
                      action={decision.action}
                      policyRule={decision.policyRule}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel
        title="Escalated cases"
        description={`Up to ${PEEK_LIMIT} escalated open cases per queue, filtered by the server; there is no escalations endpoint.`}
      >
        {escalated === null ? (
          <NoAccess permission="moderation:queue:read" />
        ) : escalated.length === 0 ? (
          <Empty hint="Claimed cases are hidden from peeks, so an escalated case somebody is already working does not appear.">
            No escalated case is open in view.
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
              {escalated.map((item) => {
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
      </Panel>

      <Panel
        title="Recent enforcement"
        description="Decisions, confirmations and appeal outcomes, from the audit trail. Newest first."
      >
        {decisions === null ? (
          <NoAccess permission="audit:log:search" />
        ) : decisions.length === 0 ? (
          <Empty>No decisions have been recorded yet.</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {decisions.map((entry) => (
              <li key={entry.id} className="px-16 py-12 text-sm">
                <div className="flex flex-wrap items-center gap-8">
                  <code className="rounded-sm bg-surface-sunken px-4 py-2 text-xs">
                    {entry.action}
                  </code>
                  {typeof entry.afterState.action === 'string' ? (
                    <span className="font-medium text-text">
                      {humanise(entry.afterState.action)}
                    </span>
                  ) : null}
                  <span className="text-text-muted">
                    by <span title={entry.actorId}>{shortId(entry.actorId)}</span>
                  </span>
                  <time className="ml-auto text-xs text-text-subtle" dateTime={entry.occurredAt}>
                    {timestamp(entry.occurredAt)}
                  </time>
                </div>
                <p className="mt-4 text-text-muted">
                  {entry.targetType === 'MODERATION_CASE' && entry.targetId ? (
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
                  ) : null}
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
      </Panel>
    </>
  );
}
