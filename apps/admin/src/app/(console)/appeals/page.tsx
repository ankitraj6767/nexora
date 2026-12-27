import type { Metadata } from 'next';
import Link from 'next/link';
import { exactCount, humanise, shortId, timestamp } from '@/lib/format';
import { Panel, ReadFailure, Empty } from '../Panel';
import { AppealReview } from './AppealReview';
import { appealReviewContext } from './review-context';
import { readAppealQueue, APPEAL_QUEUE_LIMIT } from './appeal-queue-read';

export const metadata: Metadata = { title: 'Appeals' };

/**
 * The server orders the appeals queue by time waiting and exposes only context that an independent
 * reviewer is authorized to use. An old or incomplete response is a read-only row, never a blind
 * decision form. Case links retain all of their separate evidence and private-message permissions.
 */
export default async function AppealsPage() {
  const appeals = await readAppealQueue();

  return (
    <>
      <h1 className="mb-16 text-xl">Appeals</h1>

      <Panel
        title="Waiting"
        description={`Earliest deadline first. Up to ${APPEAL_QUEUE_LIMIT} waiting appeals, not ordered by severity.`}
      >
        {appeals.status !== 'ok' ? (
          <ReadFailure result={appeals} permission="appeals:appeal:read:any" />
        ) : appeals.data.length === 0 ? (
          <Empty hint="An appeal only exists once somebody contests a decision about their own account.">
            No appeals are waiting.
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {appeals.data.map((appeal) => {
              const original = appealReviewContext(appeal);
              const canAssign = appeal.canAssign === true;
              return (
                <li key={appeal.appealId} className="px-16 py-12 text-sm">
                  <div className="flex flex-wrap items-center gap-8">
                    <span className="font-medium text-text" title={appeal.appealId}>
                      Appeal <span className="nx-num">{shortId(appeal.appealId)}</span>
                    </span>
                    <span className="text-text-muted" title={appeal.decisionId}>
                      against decision <span className="nx-num">{shortId(appeal.decisionId)}</span>
                    </span>
                    <span className="nx-pill-neutral">{humanise(appeal.status)}</span>
                    <span className={appeal.overdue ? 'nx-pill-danger' : 'nx-pill-neutral'}>
                      {appeal.overdue
                        ? `Overdue · ${timestamp(appeal.slaDeadline)}`
                        : `Due ${timestamp(appeal.slaDeadline)}`}
                    </span>
                    <time className="ml-auto text-xs text-text-subtle" dateTime={appeal.createdAt}>
                      filed {timestamp(appeal.createdAt)}
                    </time>
                  </div>
                  <div className="mt-8">
                    {appeal.structuredReason ? (
                      <span className="nx-pill-neutral">{humanise(appeal.structuredReason)}</span>
                    ) : null}
                    {appeal.statement ? (
                      <p className="mt-4 whitespace-pre-wrap text-text-muted">{appeal.statement}</p>
                    ) : (
                      <p className="mt-4 text-text-subtle">
                        No statement — somebody who simply disagrees does not have to compose an
                        argument to be heard.
                      </p>
                    )}
                  </div>
                  {original ? (
                    <section
                      aria-label="Original decision"
                      className="mt-12 rounded-md border border-border bg-surface-sunken p-12"
                    >
                      <h3 className="mb-8 text-xs font-semibold uppercase tracking-wide text-text-muted">
                        Original decision
                      </h3>
                      <dl className="space-y-8">
                        <div>
                          <dt className="font-medium text-text">Action</dt>
                          <dd>{humanise(original.action)}</dd>
                        </div>
                        <div>
                          <dt className="font-medium text-text">Policy rule</dt>
                          <dd className="break-words">{original.policyRule}</dd>
                        </div>
                        {original.durationSeconds != null ? (
                          <div>
                            <dt className="font-medium text-text">Duration</dt>
                            <dd>{exactCount(original.durationSeconds)} seconds</dd>
                          </div>
                        ) : null}
                      </dl>
                      <Link
                        href={`/cases/${encodeURIComponent(original.caseId)}`}
                        prefetch={false}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="nx-btn-secondary mt-12"
                      >
                        Open original case (new tab)
                      </Link>
                    </section>
                  ) : (
                    <p className="mt-12 text-xs text-text-subtle">
                      Original decision context is unavailable for your review. Decisions are not
                      offered without authorized original context.
                    </p>
                  )}
                  {canAssign || original ? (
                    <details className="mt-12 rounded-md border border-border px-12 py-8">
                      <summary className="nx-focusable cursor-pointer rounded-sm font-medium text-accent-text">
                        Review this appeal
                      </summary>
                      <div className="mt-12">
                        <AppealReview
                          appealId={appeal.appealId}
                          canAssign={canAssign}
                          original={original}
                        />
                      </div>
                    </details>
                  ) : (
                    <p className="mt-8 text-sm font-medium text-text-muted">Read-only appeal</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Before deciding" description="Review the decision, not the reviewer.">
        <Empty hint="The original case link opens only evidence you are separately permitted to read. Private messages are never exposed by this queue.">
          Read the cited rule and action alongside the appellant&rsquo;s statement before choosing
          an outcome.
        </Empty>
      </Panel>
    </>
  );
}
