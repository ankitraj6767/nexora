import type { Metadata } from 'next';
import Link from 'next/link';
import { deadlineLabel, exactCount, humanise, severityPill, shortId } from '@/lib/format';
import { param, queryOf } from '@/lib/read';
import { LIST_TARGET_TYPES, type ReasonOption } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure } from '../Panel';
import { ClaimButton } from './ClaimButton';
import {
  PAGE_SIZE,
  checkedQueues,
  checkedCases,
  checkedPage,
  checkedReasons,
  readQueueSection,
  type VisibleCase,
} from './queue-read';

export const metadata: Metadata = { title: 'Moderation queues' };

const ONLY_VALUES = ['OVERDUE', 'ESCALATED'] as const;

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
 * <h2>The filters are the server's</h2>
 * Minimum severity, reason, target type, the subject's language and country, and past-SLA / escalated
 * are query parameters on `GET /queues/{name}/cases` (`QueueFilter`), applied in the query next to the
 * reviewer's wellbeing opt-outs, and the result is cursor-paged in claim order. So "no severity-5 cases"
 * is a statement about the whole queue, not about the first page of it. A value the server cannot parse
 * is a `400` shown in the panel, never silently dropped.
 *
 * Country and language are the subject's own declared settings, copied onto the case when it was opened
 * (V1067); cases opened before that carry neither and match no such filter. Filtering by country needs
 * `users:pii:read:case` as well, because a matching case is an answer about the subject's country, and
 * the server audits it.
 *
 * <h2>Cases this reviewer already holds come first</h2>
 * A claimed case is invisible in the queue (`SKIP_LOCKED`), so without `GET /cases/mine` a reviewer who
 * navigated away has no way back to the case still locked to them, and it sits until the reaper runs.
 */
export default async function QueuesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const selectedQueue = param(raw.queue);
  const filters = {
    severity: param(raw.severity),
    reason: param(raw.reason),
    target: param(raw.target),
    language: param(raw.language),
    country: param(raw.country),
    only: param(raw.only)?.toUpperCase(),
  };
  const cursor = param(raw.cursor);

  const [queues, mine, cases, reasons] = await Promise.all([
    readQueueSection('/api/v1/moderation/queues', checkedQueues),
    readQueueSection('/api/v1/moderation/cases/mine', checkedCases),
    selectedQueue
      ? readQueueSection(
          `/api/v1/moderation/queues/${encodeURIComponent(selectedQueue)}/cases${queryOf({
            severity: filters.severity,
            reason: filters.reason,
            targetType: filters.target,
            language: filters.language,
            country: filters.country,
            only: filters.only,
            cursor,
            limit: String(PAGE_SIZE),
          })}`,
          (raw) => checkedPage(raw, selectedQueue, filters, cursor),
        )
      : Promise.resolve(null),
    selectedQueue
      ? readQueueSection('/api/v1/reports/reasons', checkedReasons)
      : Promise.resolve(null),
  ]);

  const filtering = Object.values(filters).some((value) => value !== undefined);

  return (
    <>
      <h1 className="mb-16 text-xl">Moderation queues</h1>

      <Panel
        title="Assigned to you"
        description="Current assigned cases available for your review. Opted-out categories are not displayed."
      >
        {mine.status !== 'ok' ? (
          <ReadFailure result={mine} permission="moderation:queue:read" />
        ) : mine.data.length === 0 ? (
          <Empty>No assigned cases available to review.</Empty>
        ) : (
          <CaseTable cases={mine.data} />
        )}
      </Panel>

      <Panel
        title="Queues"
        description="Cases available to you, ordered by overdue count, then depth."
      >
        {queues.status !== 'ok' ? (
          <ReadFailure result={queues} permission="moderation:queue:read" />
        ) : queues.data.length === 0 ? (
          <Empty hint="Queues with no cases available to you are not listed.">
            No cases available in your queues.
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {queues.data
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
          description="Read-only, in claim order. Use Claim next to take the highest-priority case; picking from a list defeats the triage order."
        >
          <FilterForm
            queueName={selectedQueue}
            filters={filters}
            reasons={reasons?.status === 'ok' ? reasons.data : null}
            filtering={filtering}
          />
          {cases === null ? null : cases.status !== 'ok' ? (
            <>
              <ReadFailure
                result={cases}
                permission={
                  filters.country
                    ? 'moderation:queue:read (and users:pii:read:case to filter by country)'
                    : 'moderation:queue:read'
                }
              />
              {cursor && cases.status === 'error' ? (
                <CursorPager
                  path="/queues"
                  params={{ queue: selectedQueue, ...filters, cursor }}
                  nextCursor={null}
                />
              ) : null}
            </>
          ) : (
            <>
              {cases.data.items.length === 0 ? (
                <Empty
                  hint={
                    filtering
                      ? 'Filtered by the server across the whole queue within cases available to you. Cases opened before language and country were recorded match neither.'
                      : 'Cases already claimed by another reviewer are not shown.'
                  }
                >
                  {filtering
                    ? 'No visible cases on this page match these filters.'
                    : 'No open cases available on this page.'}
                </Empty>
              ) : (
                <>
                  <p className="px-16 pt-12 text-xs text-text-subtle" aria-live="polite">
                    {filtering
                      ? 'Filtered by the server across the whole queue within cases available to you, in claim order.'
                      : 'Cases available to you, in claim order.'}{' '}
                    Showing {cases.data.items.length} on this page.
                  </p>
                  <CaseTable cases={cases.data.items} />
                </>
              )}
              <CursorPager
                path="/queues"
                params={{ queue: selectedQueue, ...filters, cursor }}
                nextCursor={cases.data.nextCursor}
              />
            </>
          )}
        </Panel>
      ) : null}
    </>
  );
}

/**
 * The filter form. A GET form, so a lead can paste the filtered view into a ticket.
 *
 * Reasons come from the published catalogue (`GET /reports/reasons`) and target types from the case list's
 * closed set, because the server filters the whole queue — offering only the values in view, as the
 * client-side filter used to, would hide the ones on later pages.
 */
function FilterForm({
  queueName,
  filters,
  reasons,
  filtering,
}: {
  queueName: string;
  filters: {
    severity?: string;
    reason?: string;
    target?: string;
    language?: string;
    country?: string;
    only?: string;
  };
  reasons: ReasonOption[] | null;
  filtering: boolean;
}) {
  return (
    <form
      method="GET"
      className="flex flex-wrap items-end gap-12 border-b border-border p-16"
      aria-label="Filter this queue"
    >
      <input type="hidden" name="queue" value={queueName} />
      <div>
        <label htmlFor="filter-severity" className="nx-label">
          Severity at least
        </label>
        <select
          id="filter-severity"
          name="severity"
          className="nx-input"
          defaultValue={filters.severity ?? ''}
        >
          <option value="">Any</option>
          {[5, 4, 3, 2, 1].map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="filter-reason" className="nx-label">
          Reason
        </label>
        <select
          id="filter-reason"
          name="reason"
          disabled={reasons === null}
          className="nx-input"
          defaultValue={filters.reason ?? ''}
        >
          <option value="">Any</option>
          {(reasons ?? []).map((option) => (
            <option key={option.reason} value={option.reason}>
              {humanise(option.reason)}
            </option>
          ))}
        </select>
        {reasons === null ? (
          <>
            <p className="text-xs text-text-subtle">Reason catalogue unavailable.</p>
            {filters.reason ? <input type="hidden" name="reason" value={filters.reason} /> : null}
          </>
        ) : null}
      </div>
      <div>
        <label htmlFor="filter-target" className="nx-label">
          Reported
        </label>
        <select
          id="filter-target"
          name="target"
          className="nx-input"
          defaultValue={filters.target ?? ''}
        >
          <option value="">Anything</option>
          {LIST_TARGET_TYPES.map((candidate) => (
            <option key={candidate} value={candidate}>
              {candidate === 'PROFILE' ? 'Account (profile)' : humanise(candidate)}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="filter-language" className="nx-label">
          Subject language
        </label>
        <input
          id="filter-language"
          name="language"
          className="nx-input w-96"
          defaultValue={filters.language ?? ''}
          maxLength={3}
          pattern="[A-Za-z]{2,3}"
          placeholder="hi"
          aria-describedby="filter-language-hint"
        />
        <p id="filter-language-hint" className="mt-4 text-xs text-text-subtle">
          Two or three letters.
        </p>
      </div>
      <div>
        <label htmlFor="filter-country" className="nx-label">
          Subject country
        </label>
        <input
          id="filter-country"
          name="country"
          className="nx-input w-96"
          defaultValue={filters.country ?? ''}
          maxLength={2}
          pattern="[A-Za-z]{2}"
          placeholder="IN"
          aria-describedby="filter-country-hint"
        />
        <p id="filter-country-hint" className="mt-4 text-xs text-text-subtle">
          ISO code. Needs users:pii:read:case; audited.
        </p>
      </div>
      <div>
        <label htmlFor="filter-only" className="nx-label">
          Only
        </label>
        <select id="filter-only" name="only" className="nx-input" defaultValue={filters.only ?? ''}>
          <option value="">All cases</option>
          {ONLY_VALUES.map((value) => (
            <option key={value} value={value}>
              {value === 'OVERDUE' ? 'Past SLA' : 'Escalated'}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" className="nx-btn-secondary">
        Filter
      </button>
      {filtering ? (
        <Link href={`/queues?queue=${encodeURIComponent(queueName)}`} className="nx-btn-ghost">
          Clear
        </Link>
      ) : null}
    </form>
  );
}

function CaseTable({ cases }: { cases: VisibleCase[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="nx-table">
        <thead>
          <tr>
            <th scope="col">Case</th>
            <th scope="col">Reason</th>
            <th scope="col">Reported</th>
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
                  {item.escalated ? (
                    <span className="nx-pill-danger ml-8">immediate escalation</span>
                  ) : null}
                </td>
                <td>{humanise(item.reason)}</td>
                <td>{item.targetType ? humanise(item.targetType) : 'Target not recorded'}</td>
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
    </div>
  );
}
