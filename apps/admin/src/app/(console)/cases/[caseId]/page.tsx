import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { exactCount, humanise, severityPill, shortId, timestamp } from '@/lib/format';
import { callerPermissions } from '@/lib/permissions';
import { quarantineProvenance } from '@/lib/decision-provenance';
import { param } from '@/lib/read';
import { readCaseNotes } from '@/lib/case-notes';
import { Empty, NoAccess, Panel, ReadFailure } from '../../Panel';
import { CaseContentReveal } from './CaseContentReveal';
import { CaseMessagesReveal } from './CaseMessagesReveal';
import { DecisionForm } from './DecisionForm';
import { EscalateButton } from './EscalateButton';
import { CaseNotes } from './CaseNotes';
import { ReleaseButton } from './ReleaseButton';
import { readCaseDetail } from './case-detail-read';

export const metadata: Metadata = { title: 'Case' };

/** Case targets whose content is private messages, read only through their own panel. */
const MESSAGE_TARGETS = new Set(['MESSAGE', 'CONVERSATION']);

/**
 * One moderation case.
 *
 * <h2>What this screen shows</h2>
 * The reports (without reporter identities — the server never sends them), the subject's standing, prior
 * decisions, reviewer notes, and — on request — the reported content.
 *
 * <h2>The reported content is a reveal, not part of the page load</h2>
 * `CaseContentReveal` reads `GET /moderation/content/{type}/{id}` (`posts:post:read:case`, a
 * justification header, audited with the fields shown) only when the reviewer picks or writes a reason;
 * every preset names this case. It shows the snapshot, the surrounding context (a comment's post, parent
 * and depth; a repost's original; a short video's companion post), media blurred until asked for and
 * only with `media:asset:read:case`, the active label and other open cases. Loading it with the page
 * would write a content-read audit row every time anybody opened the case.
 *
 * <h2>Private messages have their own panel, behind their own permission</h2>
 * A case about a message never goes through the content lookup (that is always a `403` for messages).
 * `CaseMessagesReveal` reads `GET /moderation/cases/{id}/messages`: `moderation:message:read:case`, a
 * justification, a step-up, the case assigned to the caller, and a server-fixed window of the reported
 * message plus a few around it, never after the report. The panel is not offered to a caller whose roles
 * lack the permission, when that can be determined, and states the conditions to everyone else; the
 * server enforces all of them either way.
 *
 * <h2>Notes are append-only and visible to case readers only</h2>
 * `GET/POST /moderation/cases/{id}/notes`. Oldest first, cursor-paged, attributed. There is no edit or
 * delete, on the server or here.
 *
 * <h2>The reporter identities are absent by design, not by omission</h2>
 * `ReportedDetail` carries a reason, the reporter's own words and a timestamp. Deliberately no reporter
 * id: a reviewer who can see who reported whom is a reviewer who can be asked to leak it, and the
 * decision does not depend on it. The message panel keeps the same rule: other participants are labels.
 */
export default async function CasePage({
  params,
  searchParams,
}: {
  params: Promise<{ caseId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { caseId } = await params;
  const raw = await searchParams;
  const lock = param(raw.lock);
  const notesCursor = param(raw.notesCursor);

  const result = await readCaseDetail(caseId);
  if (result.status === 'not-found') notFound();
  if (result.status !== 'ok')
    return (
      <Panel title="Case" description={caseId}>
        <ReadFailure result={result} permission="moderation:case:read" />
      </Panel>
    );
  const detail = result.data;
  const summary = detail.summary;
  const target =
    summary.targetType && summary.targetId
      ? { type: summary.targetType, id: summary.targetId }
      : null;
  const messageCase = target !== null && MESSAGE_TARGETS.has(target.type);

  const [notes, permissions] = await Promise.all([
    readCaseNotes(summary.caseId, notesCursor),
    // Only needed to decide whether to offer the message panel at all. It is an audited account read,
    // so it is not made for any other case.
    messageCase ? callerPermissions() : Promise.resolve(null),
  ]);

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">
          Case <span className="nx-num font-normal text-text-muted">{shortId(summary.caseId)}</span>
        </h1>
        <span className={severityPill(summary.severity)}>severity {summary.severity}</span>
        {summary.escalated ? <span className="nx-pill-danger">escalated</span> : null}
        <span className={summary.overdue ? 'nx-pill-danger' : 'nx-pill-neutral'}>
          {summary.overdue
            ? `Overdue · ${timestamp(summary.slaDeadline)}`
            : `Due ${timestamp(summary.slaDeadline)}`}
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

          {!target ? (
            <Panel title="Reported target">
              <Empty>
                The original target is not available on this case. Content and decision controls are
                not offered without an exact target.
              </Empty>
            </Panel>
          ) : messageCase ? (
            <Panel
              title="Reported messages"
              description={`${humanise(target.type)} · ${target.id}. Private messages: the strictest read in the console.`}
            >
              {permissions !== null && !permissions.has('moderation:message:read:case') ? (
                <NoAccess permission="moderation:message:read:case" />
              ) : !detail.assignedToYou ? (
                <Empty hint="Reading a private conversation is part of working the case, so the server only returns it to the reviewer holding the case with a live lock.">
                  Claim this case to read the reported message.
                </Empty>
              ) : (
                <CaseMessagesReveal
                  key={JSON.stringify([summary.caseId, lock])}
                  caseId={summary.caseId}
                  subjectHandle={detail.subject?.handle}
                  subjectId={detail.subject?.userId}
                  anchorMessageId={target.type === 'MESSAGE' ? target.id : undefined}
                />
              )}
            </Panel>
          ) : (
            <Panel
              title="Reported content"
              description={`${humanise(target.type)} · ${target.id}. Read on request, with a reason; each read is audited.`}
            >
              <CaseContentReveal
                key={JSON.stringify([summary.caseId, target.type, target.id])}
                caseId={summary.caseId}
                targetType={target.type}
                targetId={target.id}
              />
            </Panel>
          )}

          {target ? (
            <Panel
              title="Decide"
              description="Recorded against your account and audited. Some enforcement requires a second approver."
            >
              <DecisionForm
                key={JSON.stringify([summary.caseId, lock])}
                caseId={summary.caseId}
                assignedToYou={detail.assignedToYou}
                lockToken={lock}
                subjectHandle={detail.subject?.handle}
                targetType={target.type}
                targetLabel={`${humanise(target.type)} · ${target.id}`}
              />
            </Panel>
          ) : null}

          {target && detail.assignedToYou ? (
            <Panel
              title="Escalate"
              description="Not yours to decide? Send it to more senior reviewers."
            >
              <div className="p-16">
                <EscalateButton caseId={summary.caseId} />
              </div>
            </Panel>
          ) : null}

          <Panel
            title="Notes"
            description="Reviewer notes on this case, oldest first. Append-only; reading them is recorded."
          >
            <CaseNotes
              key={JSON.stringify([summary.caseId, lock, notesCursor])}
              caseId={summary.caseId}
              initialNotes={notes}
              lock={lock}
              notesCursor={notesCursor}
            />
          </Panel>
        </div>

        <div className="min-w-0">
          <Panel title="Subject" description="The account this case is about.">
            {detail.subject ? (
              <dl className="space-y-12 p-16 text-sm">
                <Field label="Account">
                  <Link
                    href={`/users/${detail.subject.userId}`}
                    prefetch={false}
                    className="nx-focusable rounded-sm text-accent-text underline"
                  >
                    {detail.subject.handle
                      ? `@${detail.subject.handle}`
                      : `Account ${shortId(detail.subject.userId)} (handle unavailable)`}
                  </Link>
                </Field>
                {/*
                  Decayed weight, not a raw count. A year-old strike weighs less than last week's, and
                  showing the count alone would make a reformed account look like a persistent one.
                */}
                <Field label="Active strike weight">
                  <span className="nx-num">{detail.subject.activeStrikeWeight.toFixed(2)}</span>
                </Field>
                <Field label="Visible strikes (up to 10)">
                  <span className="nx-num">{exactCount(detail.subject.visibleStrikes)}</span>
                </Field>
                <Field label="Recent prior cases (up to 25)">
                  <span className="nx-num">{exactCount(detail.subject.priorCases)}</span>
                </Field>
                <Field label="Distinct reporters, 90 days">
                  <span className="nx-num">
                    {exactCount(detail.subject.distinctRecentReporters)}
                  </span>
                </Field>
              </dl>
            ) : (
              <Empty>This case has no resolvable subject account.</Empty>
            )}
          </Panel>

          <Panel title="Prior decisions" description="On this case, newest first.">
            {detail.priorDecisions.length === 0 ? (
              <Empty>No previous decisions.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {detail.priorDecisions.map((decision) => {
                  const provenance = quarantineProvenance(decision);
                  return (
                    <li key={decision.decisionId} className="px-16 py-12 text-sm">
                      <div className="flex items-center gap-8">
                        <span className="font-medium text-text">{humanise(decision.action)}</span>
                        {/* A reversed decision must be visible as reversed. Counting it against the
                          subject after an appeal overturned it is the specific unfairness the appeal
                          process exists to correct. */}
                        {provenance ? (
                          <span className={provenance.className}>{provenance.label}</span>
                        ) : null}
                        {decision.reversed ? (
                          <span className="nx-pill-success">reversed on appeal</span>
                        ) : null}
                      </div>
                      <p className="mt-2 text-text-muted">{decision.policyRule}</p>
                      <time className="text-xs text-text-subtle" dateTime={decision.createdAt}>
                        {timestamp(decision.createdAt)}
                      </time>
                    </li>
                  );
                })}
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
