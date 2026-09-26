import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { absoluteTime, relativeTime } from '@/lib/format';
import { AppealForm } from './AppealForm';

export const metadata: Metadata = { title: 'Account standing' };

interface AccountStatus {
  activeStrikeWeight: number;
  activeStrikes: number;
  nextStrikeExpiry?: string;
  restrictions: { capability: string; expiresAt?: string }[];
  notices: {
    enforcementId: string;
    action: string;
    reason?: string;
    policyRule?: string;
    expiresAt?: string;
    appealable: boolean;
    decisionId?: string;
    createdAt: string;
  }[];
  inGoodStanding: boolean;
}

interface MyAppeal {
  appealId: string;
  decisionId: string;
  status: string;
  outcome?: string;
  outcomeNote?: string;
  slaDeadline?: string;
  createdAt: string;
  decidedAt?: string;
}

/** Plain words for enforcement actions. Unknown codes fall back to a readable form rather than hiding. */
const ACTIONS: Record<string, string> = {
  NO_ACTION: 'Reviewed — no action taken',
  EDUCATIONAL_NOTICE: 'Reminder about our rules',
  WARNING: 'Warning',
  CONTENT_REMOVAL: 'Content removed',
  CONTENT_LABEL_SENSITIVE: 'Content marked sensitive',
  CONTENT_LABEL_AGE_RESTRICTED: 'Content age-restricted',
  CONTENT_REACH_LIMIT: 'Content shown to fewer people',
  GEO_RESTRICTION: 'Content restricted in some countries',
  FEATURE_RESTRICTION: 'Feature restricted',
  MESSAGING_RESTRICTION: 'Messaging restricted',
  TEMPORARY_SUSPENSION: 'Account temporarily suspended',
  PERMANENT_BAN: 'Account permanently suspended',
  COMMUNITY_QUARANTINE: 'Community limited',
  COMMUNITY_REMOVAL: 'Community removed',
};

function words(code: string): string {
  return ACTIONS[code] ?? code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');
}

const APPEAL_STATUS: Record<string, string> = {
  RECEIVED: 'Waiting for review',
  IN_REVIEW: 'Being reviewed',
  DECIDED: 'Decided',
};

const OUTCOME: Record<string, string> = {
  UPHELD: 'The original decision stands',
  OVERTURNED: 'Overturned — the decision was reversed',
  MODIFIED: 'Changed — the decision was reduced',
  INVALID: 'Could not be considered',
};

/**
 * Account standing: strikes, restrictions, notices, and appeals.
 *
 * Readable in good standing too — a surface that only appears when something is wrong is one people find for
 * the first time at the worst moment. The target of enforcement-notice notifications.
 */
export default async function StandingPage() {
  let status: AccountStatus | null = null;
  let appeals: MyAppeal[] = [];
  let error: string | null = null;
  try {
    [status, appeals] = await Promise.all([
      api<AccountStatus>('/api/v1/account-status'),
      api<MyAppeal[]>('/api/v1/appeals?limit=50'),
    ]);
  } catch (caught) {
    error =
      caught instanceof ApiError ? caught.message : 'We could not load your account standing.';
  }

  const appealedDecisions = new Set(appeals.map((appeal) => appeal.decisionId));

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Account standing</h1>
      </div>

      {error || !status ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error ?? 'We could not load your account standing.'}</p>
          <Link href="/settings/standing" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : (
        <>
          <section className="nx-card p-16" aria-labelledby="summary-heading">
            <h2 id="summary-heading" className="text-base font-semibold">
              {status.inGoodStanding
                ? 'Your account is in good standing'
                : 'Action on your account'}
            </h2>
            <p className="mt-4 text-sm text-text-muted">
              {status.activeStrikes === 0
                ? 'No active strikes.'
                : `${status.activeStrikes} active ${status.activeStrikes === 1 ? 'strike' : 'strikes'}.`}
              {status.nextStrikeExpiry
                ? ` The next one expires ${relativeTime(status.nextStrikeExpiry)}.`
                : ''}
            </p>
            {status.restrictions.length > 0 ? (
              <ul className="mt-12 space-y-4 text-sm">
                {status.restrictions.map((restriction) => (
                  <li key={`${restriction.capability}-${restriction.expiresAt ?? ''}`}>
                    <span className="font-medium text-text">{words(restriction.capability)}</span>
                    <span className="text-text-muted">
                      {restriction.expiresAt
                        ? ` until ${absoluteTime(restriction.expiresAt)}`
                        : ' with no end date'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section aria-labelledby="notices-heading" className="space-y-8">
            <h2 id="notices-heading" className="text-base font-semibold">
              Decisions
            </h2>
            {status.notices.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">
                No decisions have been made about your account or content.
              </p>
            ) : (
              <ul className="space-y-8">
                {status.notices.map((notice) => (
                  <li key={notice.enforcementId} className="nx-card p-16">
                    <p className="text-sm font-semibold text-text">{words(notice.action)}</p>
                    <p className="mt-2 text-xs text-text-muted">
                      <time dateTime={notice.createdAt} title={absoluteTime(notice.createdAt)}>
                        {relativeTime(notice.createdAt)}
                      </time>
                      {notice.policyRule ? ` · Rule: ${notice.policyRule}` : ''}
                      {notice.expiresAt ? ` · Ends ${absoluteTime(notice.expiresAt)}` : ''}
                    </p>
                    {notice.reason ? (
                      <p className="mt-8 text-sm text-text">{words(notice.reason)}</p>
                    ) : null}
                    {notice.appealable && notice.decisionId ? (
                      appealedDecisions.has(notice.decisionId) ? (
                        <p className="mt-8 text-xs text-text-muted">
                          You’ve appealed this. See below.
                        </p>
                      ) : (
                        <AppealForm decisionId={notice.decisionId} />
                      )
                    ) : (
                      <p className="mt-8 text-xs text-text-subtle">This can’t be appealed.</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="appeals-heading" className="space-y-8">
            <h2 id="appeals-heading" className="text-base font-semibold">
              Your appeals
            </h2>
            {appeals.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">You haven’t filed any appeals.</p>
            ) : (
              <ul className="space-y-8">
                {appeals.map((appeal) => (
                  <li key={appeal.appealId} className="nx-card p-16">
                    <p className="text-sm font-semibold text-text">
                      {appeal.outcome
                        ? (OUTCOME[appeal.outcome] ?? words(appeal.outcome))
                        : (APPEAL_STATUS[appeal.status] ?? words(appeal.status))}
                    </p>
                    <p className="mt-2 text-xs text-text-muted">
                      Filed {relativeTime(appeal.createdAt)}
                      {!appeal.decidedAt && appeal.slaDeadline
                        ? ` · Review due by ${absoluteTime(appeal.slaDeadline)}`
                        : ''}
                      {appeal.decidedAt ? ` · Decided ${relativeTime(appeal.decidedAt)}` : ''}
                    </p>
                    {appeal.outcomeNote ? (
                      <p className="mt-8 whitespace-pre-wrap text-sm text-text">
                        {appeal.outcomeNote}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
