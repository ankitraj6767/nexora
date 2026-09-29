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
import { callerPermissions } from '@/lib/permissions';
import { param, queryOf, read } from '@/lib/read';
import type { CaseDetail, CaseNote, Page } from '@/lib/types';
import { CursorPager, Empty, ErrorState, NoAccess, Panel, ReadFailure } from '../../Panel';
import { CaseContentReveal } from './CaseContentReveal';
import { CaseMessagesReveal } from './CaseMessagesReveal';
import { DecisionForm } from './DecisionForm';
import { EscalateButton } from './EscalateButton';
import { NoteForm } from './NoteForm';
import { ReleaseButton } from './ReleaseButton';

export const metadata: Metadata = { title: 'Case' };

const NOTES_PAGE_SIZE = 50;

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
  const messageCase = MESSAGE_TARGETS.has(summary.targetType);

  const [notes, permissions] = await Promise.all([
    read<Page<CaseNote>>(
      `/api/v1/moderation/cases/${encodeURIComponent(summary.caseId)}/notes${queryOf({
        cursor: notesCursor,
        limit: String(NOTES_PAGE_SIZE),
      })}`,
    ),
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

          {messageCase ? (
            <Panel
              title="Reported messages"
              description={`${humanise(summary.targetType)} · ${summary.targetId}. Private messages: the strictest read in the console.`}
            >
              {permissions !== null && !permissions.has('moderation:message:read:case') ? (
                <NoAccess permission="moderation:message:read:case" />
              ) : !detail.assignedToYou ? (
                <Empty hint="Reading a private conversation is part of working the case, so the server only returns it to the reviewer holding the case with a live lock.">
                  Claim this case to read the reported message.
                </Empty>
              ) : (
                <CaseMessagesReveal
                  caseId={summary.caseId}
                  subjectHandle={detail.subject?.handle}
                />
              )}
            </Panel>
          ) : (
            <Panel
              title="Reported content"
              description={`${humanise(summary.targetType)} · ${summary.targetId}. Read on request, with a reason; each read is audited.`}
            >
              <CaseContentReveal
                caseId={summary.caseId}
                targetType={summary.targetType}
                targetId={summary.targetId}
              />
            </Panel>
          )}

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

          <Panel
            title="Notes"
            description="Reviewer notes on this case, oldest first. Append-only; reading them is recorded."
          >
            {notes.status !== 'ok' ? (
              <ReadFailure result={notes} permission="moderation:case:read" />
            ) : notes.data.items.length === 0 && !notesCursor ? (
              <Empty hint="Staff-raised cases start with the note that raised them.">
                No notes yet.
              </Empty>
            ) : (
              <>
                <ol className="divide-y divide-border" aria-label="Case notes, oldest first">
                  {notes.data.items.map((note) => (
                    <li key={note.noteId} className="px-16 py-12 text-sm">
                      <div className="flex flex-wrap items-center gap-8 text-xs text-text-muted">
                        <span className="font-medium text-text">
                          {note.byYou ? (
                            'You'
                          ) : note.authorHandle ? (
                            `@${note.authorHandle}`
                          ) : (
                            <span title={note.authorId}>{shortId(note.authorId)}</span>
                          )}
                        </span>
                        {note.kind === 'ESCALATION' ? (
                          <span className="nx-pill-warning">
                            Escalation
                            {note.fromQueue && note.toQueue
                              ? note.fromQueue === note.toQueue
                                ? ` · stayed in ${note.toQueue}`
                                : ` · ${note.fromQueue} → ${note.toQueue}`
                              : ''}
                          </span>
                        ) : (
                          <span className="nx-pill-neutral">Note</span>
                        )}
                        <time className="ml-auto" dateTime={note.createdAt}>
                          {timestamp(note.createdAt)}
                        </time>
                      </div>
                      <p className="mt-4 whitespace-pre-wrap break-words text-text">{note.body}</p>
                    </li>
                  ))}
                </ol>
                <CursorPager
                  path={`/cases/${encodeURIComponent(summary.caseId)}`}
                  params={{ lock, notesCursor }}
                  nextCursor={notes.data.nextCursor}
                  cursorParam="notesCursor"
                />
              </>
            )}
            <NoteForm caseId={summary.caseId} />
          </Panel>
        </div>

        <div className="min-w-0">
          <Panel title="Subject" description="The account this case is about.">
            {detail.subject ? (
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
