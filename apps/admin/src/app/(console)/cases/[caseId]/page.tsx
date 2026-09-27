import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import {
  deadlineLabel,
  exactCount,
  humanise,
  severityPill,
  shortId,
  timestamp,
} from '@/lib/format';
import type { CaseDetail } from '@/lib/types';
import { Panel, Empty, ErrorState } from '../../Panel';
import { DecisionForm } from './DecisionForm';
import { ReleaseButton } from './ReleaseButton';
import { EscalateButton } from './EscalateButton';

export const metadata: Metadata = { title: 'Case' };

/**
 * One moderation case.
 *
 * <h2>What this screen shows, and what it cannot</h2>
 * The reports (without reporter identities — the server never sends them), the subject's standing, and
 * prior decisions. It does **not** show the reported content, because there is no endpoint that returns
 * it for a case: `POSTS_POST_READ_CASE` and `MEDIA_ASSET_READ_CASE` are catalogued and reachable by no
 * route, and `CaseDetail` carries no content snapshot (checked against `CaseService.CaseDetail`: summary,
 * policy version, minimum role, reports, subject, assignment, prior decisions — nothing else). That is a
 * real gap and it is named on the page rather than hidden, because a reviewer who cannot see what was
 * reported cannot decide, and a console that implied otherwise would be worse than one that admits it.
 *
 * Private messages are a stricter version of the same rule: `moderation:message:read:case` exists and no
 * route returns message content for a case, so nothing here attempts to fetch it. When one does, it
 * belongs in its own panel behind that permission, not folded into this one.
 *
 * <h2>The reporter identities are absent by design, not by omission</h2>
 * `ReportedDetail` carries a reason, the reporter's own words and a timestamp. Deliberately no reporter
 * id: a reviewer who can see who reported whom is a reviewer who can be asked to leak it, and the
 * decision does not depend on it.
 */
export default async function CasePage({
  params,
  searchParams,
}: {
  params: Promise<{ caseId: string }>;
  searchParams: Promise<{ lock?: string }>;
}) {
  const { caseId } = await params;
  const { lock } = await searchParams;

  let detail: CaseDetail;
  try {
    detail = await api<CaseDetail>(`/api/v1/moderation/cases/${encodeURIComponent(caseId)}`);
  } catch (error) {
    if (error instanceof ApiError) {
      // 404 for an unknown case and for one this reviewer may not see — the server does not
      // distinguish them, and neither does this.
      if (error.status === 404) {
        notFound();
      }
      return (
        <Panel title="Case" description={caseId}>
          <ErrorState message={error.message} requestId={error.requestId} />
        </Panel>
      );
    }
    throw error;
  }

  const summary = detail.summary;
  const deadline = deadlineLabel(summary.slaDeadline);

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">
          Case <span className="nx-num font-normal text-text-muted">{shortId(summary.caseId)}</span>
        </h1>
        <span className={severityPill(summary.severity)}>severity {summary.severity}</span>
        {summary.escalated ? <span className="nx-pill-danger">escalated</span> : null}
        <span className={deadline.overdue ? 'nx-pill-danger' : 'nx-pill-neutral'}>
          {deadline.label}
        </span>
        <div className="ml-auto flex gap-8">
          <Link href="/queues" className="nx-btn-ghost">
            Back to queues
          </Link>
          {detail.assignedToYou ? <ReleaseButton caseId={summary.caseId} /> : null}
        </div>
      </div>

      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0">
          <Panel
            title="Reports"
            description={`${exactCount(summary.distinctReporters)} distinct reporter(s). Reporter identities are never shown.`}
          >
            {detail.reports.length === 0 ? (
              <Empty>This case has no report details.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {detail.reports.map((report, index) => (
                  <li key={`${report.createdAt}-${index}`} className="px-16 py-12">
                    <div className="flex flex-wrap items-center gap-8">
                      <span className="font-medium text-text">{humanise(report.reason)}</span>
                      {report.withdrawn ? <span className="nx-pill-neutral">withdrawn</span> : null}
                      <time
                        className="ml-auto text-xs text-text-subtle"
                        dateTime={report.createdAt}
                      >
                        {timestamp(report.createdAt)}
                      </time>
                    </div>
                    {report.detail ? (
                      <p className="mt-8 whitespace-pre-wrap text-sm text-text-muted">
                        {report.detail}
                      </p>
                    ) : (
                      <p className="mt-8 text-sm text-text-subtle">No description given.</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {/*
            Named rather than omitted. Brief §69: never imply a capability that does not exist. A
            reviewer needs to know that the absence of the content is a missing endpoint and not an
            empty post.
          */}
          <Panel
            title="Reported content"
            description={`${humanise(summary.targetType)} · ${summary.targetId}`}
          >
            <Empty hint="posts:post:read:case and media:asset:read:case are defined and reachable by no route yet, so the console cannot fetch it.">
              The reported content cannot be shown here yet.
            </Empty>
          </Panel>

          <Panel
            title="Decide"
            description="Recorded against your account, applied immediately, and audited."
          >
            <DecisionForm caseId={summary.caseId} lockToken={lock} lockExpiresAt={undefined} />
          </Panel>

          {detail.assignedToYou ? (
            <Panel
              title="Escalate"
              description="Not yours to decide? Send it to more senior reviewers."
            >
              <div className="p-16">
                <EscalateButton caseId={summary.caseId} />
              </div>
            </Panel>
          ) : null}
        </div>

        <div className="min-w-0">
          <Panel title="Subject" description="The account this case is about.">
            <dl className="space-y-12 p-16 text-sm">
              <Field label="Account">
                <Link
                  href={`/users/${detail.subject.userId}`}
                  className="nx-focusable rounded-sm text-accent-text underline"
                >
                  @{detail.subject.handle}
                </Link>
              </Field>
              {/*
                Decayed weight, not a raw count. A year-old strike weighs less than last week's, and
                showing the count alone would make a reformed account look like a persistent one.
              */}
              <Field label="Active strike weight">
                <span className="nx-num">{detail.subject.activeStrikeWeight.toFixed(2)}</span>
              </Field>
              <Field label="Visible strikes">
                <span className="nx-num">{exactCount(detail.subject.visibleStrikes)}</span>
              </Field>
              <Field label="Prior cases">
                <span className="nx-num">{exactCount(detail.subject.priorCases)}</span>
              </Field>
              <Field label="Distinct reporters, 90 days">
                <span className="nx-num">{exactCount(detail.subject.distinctRecentReporters)}</span>
              </Field>
            </dl>
          </Panel>

          <Panel title="Prior decisions" description="On this account, newest first.">
            {detail.priorDecisions.length === 0 ? (
              <Empty>No previous decisions.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {detail.priorDecisions.map((decision) => (
                  <li key={decision.decisionId} className="px-16 py-12 text-sm">
                    <div className="flex items-center gap-8">
                      <span className="font-medium text-text">{humanise(decision.action)}</span>
                      {/* A reversed decision must be visible as reversed. Counting it against the
                          subject after an appeal overturned it is the specific unfairness the appeal
                          process exists to correct. */}
                      {decision.reversed ? (
                        <span className="nx-pill-success">reversed on appeal</span>
                      ) : null}
                    </div>
                    <p className="mt-2 text-text-muted">{decision.policyRule}</p>
                    <time className="text-xs text-text-subtle" dateTime={decision.createdAt}>
                      {timestamp(decision.createdAt)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Case" description="Routing and provenance.">
            <dl className="space-y-12 p-16 text-sm">
              <Field label="Queue">{summary.queueName}</Field>
              <Field label="Reason">{humanise(summary.reason)}</Field>
              <Field label="Status">{humanise(summary.status)}</Field>
              <Field label="Priority score">
                <span className="nx-num">{exactCount(summary.priorityScore)}</span>
              </Field>
              <Field label="Policy version">
                {detail.policyVersion === undefined ? '—' : String(detail.policyVersion)}
              </Field>
              <Field label="Minimum role">{detail.minimumRole ?? '—'}</Field>
              <Field label="Opened">{timestamp(summary.createdAt)}</Field>
            </dl>
          </Panel>
        </div>
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</dt>
      <dd className="mt-2 text-text">{children}</dd>
    </div>
  );
}
