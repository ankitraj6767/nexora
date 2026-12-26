import Link from 'next/link';
import { humanise, relativeTime, shortId, timestamp } from '@/lib/format';
import { ConfirmDecision } from './ConfirmDecision';
import type { PendingReview } from './pending-review';
export function PendingReviewTable({ rows }: { rows: PendingReview[] }) {
  return (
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
        {rows.map((decision) => (
          <tr key={decision.decisionId}>
            <td title={decision.decisionId} className="nx-num">
              {shortId(decision.decisionId)}
            </td>
            <td>
              <span className="nx-pill-danger">{humanise(decision.action)}</span>
              {decision.action === 'COMMUNITY_QUARANTINE' && decision.quarantine ? (
                <dl className="mt-8 space-y-4 text-sm">
                  <dt className="font-semibold">Duration requested</dt>
                  <dd>{decision.quarantine.durationSeconds === 86400 ? '24 hours' : '7 days'}</dd>
                  <dt className="font-semibold">Owner-facing explanation</dt>
                  <dd className="whitespace-pre-wrap break-words">
                    {decision.quarantine.ownerExplanation}
                  </dd>
                  <dt className="font-semibold">Owner-facing remediation</dt>
                  <dd className="whitespace-pre-wrap break-words">
                    {decision.quarantine.ownerRemediation}
                  </dd>
                </dl>
              ) : null}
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
              {decision.action === 'COMMUNITY_QUARANTINE' ? (
                <p className="text-sm text-text-muted">
                  {decision.quarantine
                    ? 'Read-only review. Quarantine confirmation is unavailable.'
                    : 'Incomplete pending quarantine notice. Confirmation is unavailable.'}
                </p>
              ) : (
                <ConfirmDecision
                  decisionId={decision.decisionId}
                  action={decision.action}
                  policyRule={decision.policyRule}
                />
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
