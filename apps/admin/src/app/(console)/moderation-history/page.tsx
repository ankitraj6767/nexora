import type { Metadata } from 'next';
import { quarantineProvenance } from '@/lib/decision-provenance';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { humanise, shortId, timestamp } from '@/lib/format';
import { param } from '@/lib/read';
import { isUuid, isoDate } from '@/lib/validate';
import type { DecisionView } from '@/lib/types';
import { Empty, ErrorState, Panel, ReadFailure } from '../Panel';
import { readAccountSelf } from '../users/[userId]/account-detail-read';
import { HISTORY_ACTIONS, readDecisionHistory } from './decision-history-read';
import { MODERATION_AUDIT_ACTIONS, readModerationAudit } from './moderation-audit-read';

export const metadata: Metadata = { title: 'Moderation history' };

/** A `YYYY-MM-DD` as the start of that UTC day, or undefined when it is not one. */
function startOfDay(value: string | undefined): string | undefined {
  if (!value || isoDate(value) === null) {
    return undefined;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** A `YYYY-MM-DD` as the start of the *next* UTC day, so "until the 30th" includes the 30th. */
function endOfDay(value: string | undefined): string | undefined {
  const start = startOfDay(value);
  return start ? new Date(new Date(start).getTime() + 86_400_000).toISOString() : undefined;
}

const link = 'nx-focusable rounded-sm text-accent-text underline';

/**
 * Moderation history: the decision list, the audit trail's moderation actions, and opening a case by id.
 *
 * <h2>Two sources, two permissions</h2>
 * Decisions come from `GET /moderation/decisions` (`moderation:case:read`), so a `MODERATOR` — who is
 * deliberately denied `audit:log:search` — can read them. The audit trail panel below still needs
 * `audit:log:search` and covers what the decision list does not: confirmations, appeal outcomes,
 * escalations and assignments. Each panel degrades to its own refusal, so either source alone is useful.
 *
 * <h2>Who decided is audit-log information</h2>
 * The server returns `decidedBy` only on the caller's own decisions or to a holder of `audit:log:search`, and
 * refuses an `actorId` filter naming a colleague without it. Its `decided_by` column is `NOT NULL`, so an
 * absent `decidedBy` means withheld — rendered as that, never as "system" or "unknown".
 *
 * The two panels' filters have distinct names (`action` / `auditAction`, `actorId` / `auditActorId`) and
 * each form carries the other's current values, so filtering one does not reset the other.
 */
export default async function ModerationHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  // The case lookup is a GET form on this page; a valid id goes straight to the case screen.
  const caseId = param(raw.caseId);
  if (caseId && isUuid(caseId)) {
    redirect(`/cases/${caseId}`);
  }

  // ---- decision list filters
  const action = param(raw.action);
  const mine = param(raw.mine) === '1';
  const actorIdInput = param(raw.actorId);
  // The account screen links here with `targetUserId`; until the decision form is submitted (which always
  // sends `subjectUserId`, even empty), it seeds the decision list's subject filter too.
  const targetUserId = param(raw.targetUserId);
  const subjectUserId = raw.subjectUserId === undefined ? targetUserId : param(raw.subjectUserId);
  const sinceDate = param(raw.since);
  const untilDate = param(raw.until);
  const cursor = param(raw.cursor);

  // ---- audit trail filters
  const auditAction = param(raw.auditAction) ?? MODERATION_AUDIT_ACTIONS[0].value;
  const auditActorId = param(raw.auditActorId);
  const before = param(raw.before);
  const beforeId = param(raw.beforeId);

  const errors: string[] = [];
  if (action && !(HISTORY_ACTIONS as readonly string[]).includes(action)) {
    errors.push('That is not a decision action.');
  }
  if (actorIdInput && !isUuid(actorIdInput)) {
    errors.push('The reviewer id is not a UUID.');
  }
  if (subjectUserId && !isUuid(subjectUserId)) {
    errors.push('The subject account id is not a UUID.');
  }
  if ((sinceDate && !startOfDay(sinceDate)) || (untilDate && !startOfDay(untilDate))) {
    errors.push('Dates are YYYY-MM-DD.');
  }

  if (
    sinceDate &&
    untilDate &&
    startOfDay(sinceDate) &&
    startOfDay(untilDate) &&
    sinceDate > untilDate
  )
    errors.push('Until must be on or after Since.');
  const me = mine ? await readAccountSelf() : null;
  if (mine && me?.status !== 'ok') {
    errors.push('Your own account id could not be read, so “only decisions I made” cannot apply.');
  }
  const actorId = mine ? (me?.status === 'ok' ? me.data : undefined) : actorIdInput;
  const selectedFilters = {
    action,
    actorId,
    subjectUserId,
    since: startOfDay(sinceDate),
    until: endOfDay(untilDate),
    ownActor: mine ? actorId : undefined,
  };

  const [decisions, entries] = await Promise.all([
    errors.length > 0 ? null : readDecisionHistory(selectedFilters, cursor),
    readModerationAudit({
      action: auditAction,
      targetUserId,
      actorId: auditActorId,
      before,
      beforeId,
    }),
  ]);

  // Distinguish a native refusal from an unavailable or malformed audit response.
  const auditVisibility =
    entries.status === 'ok' ? 'confirmed' : entries.status === 'forbidden' ? 'denied' : 'unknown';

  const decisionParams = {
    action,
    mine: mine ? '1' : undefined,
    actorId: mine ? undefined : actorIdInput,
    subjectUserId,
    since: sinceDate,
    until: untilDate,
  };
  const auditParams = { auditAction, targetUserId, auditActorId };

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">Moderation history</h1>
        <Link href="/cases" prefetch={false} className="nx-btn-secondary ml-auto">
          Browse cases
        </Link>
      </div>

      <Panel
        title="Open a case"
        description="Paste a case id from a ticket, an appeal or a decision."
      >
        <form method="GET" className="flex flex-wrap items-end gap-8 p-16">
          <div className="min-w-0 flex-1">
            <label htmlFor="caseId" className="nx-label">
              Case id
            </label>
            <input
              id="caseId"
              name="caseId"
              className="nx-input font-mono"
              defaultValue={caseId ?? ''}
              aria-invalid={caseId !== undefined}
              aria-describedby={caseId !== undefined ? 'caseId-error' : undefined}
            />
            {caseId !== undefined ? (
              <p id="caseId-error" className="mt-4 text-xs text-danger">
                That is not a case id. Case ids are UUIDs.
              </p>
            ) : null}
          </div>
          <button type="submit" className="nx-btn-secondary">
            Open case
          </button>
        </form>
      </Panel>

      <Panel
        title="Decisions"
        description="Newest first, from the decision list. Filters compose with AND; dates are UTC days."
      >
        <form method="GET" className="flex flex-wrap items-end gap-8 border-b border-border p-16">
          {Object.entries({ ...auditParams, before, beforeId }).map(([name, value]) =>
            value ? <input key={name} type="hidden" name={name} value={value} /> : null,
          )}
          <div>
            <label htmlFor="action" className="nx-label">
              Action
            </label>
            <select id="action" name="action" className="nx-input" defaultValue={action ?? ''}>
              <option value="">Any</option>
              {HISTORY_ACTIONS.map((value) => (
                <option key={value} value={value}>
                  {humanise(value)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="subjectUserId" className="nx-label">
              Subject account id
            </label>
            <input
              id="subjectUserId"
              name="subjectUserId"
              className="nx-input"
              defaultValue={subjectUserId ?? ''}
              placeholder="any"
            />
          </div>
          <div>
            <label htmlFor="actorId" className="nx-label">
              Reviewer id
            </label>
            <input
              id="actorId"
              name="actorId"
              className="nx-input"
              defaultValue={mine ? '' : (actorIdInput ?? '')}
              placeholder="any"
              aria-describedby="actorId-hint"
            />
          </div>
          <div className="flex min-h-tap items-center gap-8">
            <input
              id="mine"
              name="mine"
              type="checkbox"
              value="1"
              defaultChecked={mine}
              className="nx-focusable"
            />
            <label htmlFor="mine" className="text-sm text-text">
              Only decisions I made
            </label>
          </div>
          <div>
            <label htmlFor="since" className="nx-label">
              From
            </label>
            <input
              id="since"
              name="since"
              type="date"
              className="nx-input"
              defaultValue={sinceDate ?? ''}
            />
          </div>
          <div>
            <label htmlFor="until" className="nx-label">
              Until
            </label>
            <input
              id="until"
              name="until"
              type="date"
              className="nx-input"
              defaultValue={untilDate ?? ''}
            />
          </div>
          <button type="submit" className="nx-btn-secondary">
            Filter
          </button>
          <p id="actorId-hint" className="w-full text-xs text-text-subtle">
            Filtering by another reviewer, and seeing who made other people&rsquo;s decisions, needs{' '}
            <code>audit:log:search</code>. Without it you can filter by your own decisions.
          </p>
        </form>
        {decisions === null ? (
          <ErrorState message={errors.join(' ')} />
        ) : decisions.status !== 'ok' ? (
          <>
            <ReadFailure
              result={decisions}
              permission="moderation:case:read"
              notFound="The requested decision page is unavailable."
            />
            {cursor && decisions.status !== 'forbidden' ? (
              <DecisionPager
                params={{ ...decisionParams, ...auditParams, before, beforeId }}
                cursor={cursor}
                nextCursor={null}
              />
            ) : null}
          </>
        ) : (
          <>
            {decisions.data.items.length === 0 ? (
              <Empty hint="Decisions outside your current reviewer scope are excluded by the server.">
                No decisions available to you on this page.
              </Empty>
            ) : (
              <div className="overflow-x-auto">
                <table className="nx-table">
                  <caption className="sr-only">Decisions</caption>
                  <thead>
                    <tr>
                      <th scope="col">When</th>
                      <th scope="col">Action</th>
                      <th scope="col">Case</th>
                      <th scope="col">Reason and rule</th>
                      <th scope="col">Subject</th>
                      <th scope="col">Decided by</th>
                      <th scope="col">Appeal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {decisions.data.items.map((decision) => {
                      const provenance = quarantineProvenance(decision);
                      return (
                        <tr key={decision.decisionId}>
                          <td className="text-xs">{timestamp(decision.createdAt)}</td>
                          <td>
                            {humanise(decision.action)}
                            <span className="mt-2 flex flex-wrap gap-4">
                              {decision.reversed ? (
                                <span
                                  className="nx-pill-neutral"
                                  title={
                                    decision.reversedAt ? timestamp(decision.reversedAt) : undefined
                                  }
                                >
                                  reversed
                                </span>
                              ) : null}
                              {provenance ? (
                                <span className={provenance.className}>{provenance.label}</span>
                              ) : decision.requiresConfirmation ? (
                                decision.confirmed ? (
                                  <span className="nx-pill-success">confirmed</span>
                                ) : (
                                  <span className="nx-pill-warning">awaiting second approver</span>
                                )
                              ) : null}
                            </span>
                          </td>
                          <td>
                            <Link
                              href={`/cases/${decision.caseId}`}
                              prefetch={false}
                              className={link}
                              title={decision.caseId}
                            >
                              {shortId(decision.caseId)}
                            </Link>
                          </td>
                          <td className="text-xs">
                            {humanise(decision.caseReason)}
                            <span className="block text-text-subtle">
                              {decision.policyRule} · policy v{decision.policyVersion}
                            </span>
                          </td>
                          <td>
                            {decision.subjectUserId ? (
                              <Link
                                href={`/users/${decision.subjectUserId}`}
                                prefetch={false}
                                className={link}
                                title={decision.subjectUserId}
                              >
                                {shortId(decision.subjectUserId)}
                              </Link>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            <DecidedBy decision={decision} auditVisibility={auditVisibility} />
                          </td>
                          <td className="text-xs">
                            {decision.appeal ? (
                              <span title={decision.appeal.appealId}>
                                {humanise(decision.appeal.status)}
                                {decision.appeal.outcome
                                  ? ` · ${humanise(decision.appeal.outcome).toLowerCase()}`
                                  : ''}
                              </span>
                            ) : (
                              'none'
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <DecisionPager
              params={{ ...decisionParams, ...auditParams, before, beforeId }}
              cursor={cursor}
              nextCursor={decisions.data.nextCursor}
            />
          </>
        )}
      </Panel>

      <Panel
        title="Moderation actions in the audit trail"
        description="Confirmations, appeal outcomes, escalations and assignments, newest first. Needs audit:log:search."
      >
        <form method="GET" className="flex flex-wrap items-end gap-8 border-b border-border p-16">
          {Object.entries({ ...decisionParams, cursor }).map(([name, value]) =>
            value && name !== 'subjectUserId' ? (
              <input key={name} type="hidden" name={name} value={value} />
            ) : null,
          )}
          {/* Always sent, so the subject filter above stops following `targetUserId` once either form
              has been used. */}
          <input type="hidden" name="subjectUserId" value={subjectUserId ?? ''} />
          <div>
            <label htmlFor="auditAction" className="nx-label">
              Action
            </label>
            <select
              id="auditAction"
              name="auditAction"
              className="nx-input"
              defaultValue={auditAction}
            >
              {!MODERATION_AUDIT_ACTIONS.some((option) => option.value === auditAction) ? (
                <option value={auditAction} disabled>
                  Invalid audit action
                </option>
              ) : null}
              {MODERATION_AUDIT_ACTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="targetUserId" className="nx-label">
              Subject account id
            </label>
            <input
              id="targetUserId"
              name="targetUserId"
              className="nx-input"
              defaultValue={targetUserId ?? ''}
              placeholder="any"
            />
          </div>
          <div>
            <label htmlFor="auditActorId" className="nx-label">
              Reviewer id
            </label>
            <input
              id="auditActorId"
              name="auditActorId"
              className="nx-input"
              defaultValue={auditActorId ?? ''}
              placeholder="any"
            />
          </div>
          <button type="submit" className="nx-btn-secondary">
            Filter
          </button>
        </form>
        {before && !beforeId ? (
          <p className="px-16 py-8 text-xs text-text-muted">
            This older URL uses a timestamp-only boundary and excludes ties at that time. Return to
            newest for exact row continuation.
          </p>
        ) : null}
        {entries.status !== 'ok' ? (
          <>
            <ReadFailure result={entries} permission="audit:log:search" />
            {entries.status !== 'forbidden' && (before || beforeId) ? (
              <AuditPager
                params={{ ...decisionParams, ...auditParams, cursor }}
                onLaterPage
                nextBoundary={null}
              />
            ) : null}
          </>
        ) : (
          <>
            {entries.data.items.length === 0 ? (
              <Empty hint="The audit trail records moderation actions as they are taken.">
                Nothing recorded on this page for this filter.
              </Empty>
            ) : (
              <div className="overflow-x-auto">
                <table className="nx-table">
                  <caption className="sr-only">Moderation actions in the audit trail</caption>
                  <thead>
                    <tr>
                      <th scope="col">When</th>
                      <th scope="col">Reviewer</th>
                      <th scope="col">Subject</th>
                      <th scope="col">Case / target</th>
                      <th scope="col">Rule or note</th>
                      <th scope="col">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.data.items.map((entry) => (
                      <tr key={entry.id}>
                        <td className="text-xs">{timestamp(entry.occurredAt)}</td>
                        <td title={entry.actorId}>
                          {shortId(entry.actorId)}
                          {entry.actorRoles.length > 0 ? (
                            <span className="block text-xs text-text-subtle">
                              {entry.actorRoles.join(', ')}
                            </span>
                          ) : null}
                        </td>
                        <td>
                          {entry.targetUserId ? (
                            <Link
                              href={`/users/${entry.targetUserId}`}
                              prefetch={false}
                              className={link}
                              title={entry.targetUserId}
                            >
                              {shortId(entry.targetUserId)}
                            </Link>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          {entry.targetType === 'MODERATION_CASE' && entry.targetId ? (
                            <Link
                              href={`/cases/${entry.targetId}`}
                              prefetch={false}
                              className={link}
                              title={entry.targetId}
                            >
                              case {shortId(entry.targetId)}
                            </Link>
                          ) : entry.targetId ? (
                            <span title={entry.targetId}>
                              {entry.targetType ?? 'target'} {shortId(entry.targetId)}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="whitespace-pre-wrap text-xs">
                          {entry.justification ?? '—'}
                        </td>
                        <td className="text-xs">
                          <span
                            className={
                              entry.outcome === 'ALLOWED' ? 'nx-pill-neutral' : 'nx-pill-danger'
                            }
                          >
                            {humanise(entry.outcome)}
                          </span>
                          {Object.keys(entry.afterState).length > 0 ? (
                            <code className="block mt-4">{JSON.stringify(entry.afterState)}</code>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <AuditPager
              params={{ ...decisionParams, ...auditParams, cursor }}
              onLaterPage={Boolean(before ?? beforeId)}
              nextBoundary={entries.data.nextBoundary}
            />
          </>
        )}
      </Panel>
    </>
  );
}

/**
 * The deciding reviewer, or why it is not shown.
 *
 * Absent `decidedBy` is a withholding, not a missing value (`decided_by` is `NOT NULL`). When the audit read
 * on this page was answered the caller holds `audit:log:search` and the server would have included it, so
 * that combination is reported as the server's omission rather than guessed at.
 */
function DecidedBy({
  decision,
  auditVisibility,
}: {
  decision: DecisionView;
  auditVisibility: 'confirmed' | 'denied' | 'unknown';
}) {
  if (decision.decidedByYou) {
    return <span className="font-medium">You</span>;
  }
  if (decision.decidedBy) {
    return (
      <Link
        href={`/users/${decision.decidedBy}`}
        prefetch={false}
        className={link}
        title={decision.decidedBy}
      >
        {shortId(decision.decidedBy)}
      </Link>
    );
  }
  return (
    <span className="text-xs text-text-muted">
      Withheld
      <span className="block text-text-subtle">
        {auditVisibility === 'confirmed'
          ? 'not included by the server'
          : auditVisibility === 'denied'
            ? 'another reviewer; needs audit:log:search'
            : 'reviewer identity not included; audit access not confirmed'}
      </span>
    </span>
  );
}

/** Decision list reads are audited. Explicit document GET preserves every current filter and no prefetch. */
function DecisionPager({
  params,
  cursor,
  nextCursor,
}: {
  params: Record<string, string | undefined>;
  cursor?: string;
  nextCursor: string | null;
}) {
  if (!cursor && !nextCursor) return null;
  const fields = (
    <>
      {Object.entries(params).map(([key, value]) =>
        key === 'subjectUserId' || value ? (
          <input key={key} type="hidden" name={key} value={value ?? ''} />
        ) : null,
      )}
    </>
  );
  return (
    <nav
      aria-label="Decision pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <form action="/moderation-history" method="get">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {nextCursor ? (
        <form action="/moderation-history" method="get" className="ml-auto">
          {fields}
          <input type="hidden" name="cursor" value={nextCursor} />
          <button type="submit" className="nx-btn-secondary">
            Next page
          </button>
        </form>
      ) : null}
    </nav>
  );
}

/** Audit trail reads are audited; preserve current decision filters and exact tuple without speculative GET. */
function AuditPager({
  params,
  onLaterPage,
  nextBoundary,
}: {
  params: Record<string, string | undefined>;
  onLaterPage: boolean;
  nextBoundary: { before: string; beforeId: string } | null;
}) {
  if (!onLaterPage && !nextBoundary) return null;
  const fields = (
    <>
      {Object.entries(params).map(([key, value]) =>
        key === 'subjectUserId' || value ? (
          <input key={key} type="hidden" name={key} value={value ?? ''} />
        ) : null,
      )}
    </>
  );
  return (
    <nav
      aria-label="Audit trail pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {onLaterPage ? (
        <form action="/moderation-history" method="get">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the newest
          </button>
        </form>
      ) : null}
      {nextBoundary ? (
        <form action="/moderation-history" method="get" className="ml-auto">
          {fields}
          <input type="hidden" name="before" value={nextBoundary.before} />
          <input type="hidden" name="beforeId" value={nextBoundary.beforeId} />
          <button type="submit" className="nx-btn-secondary">
            Older
          </button>
        </form>
      ) : null}
    </nav>
  );
}
