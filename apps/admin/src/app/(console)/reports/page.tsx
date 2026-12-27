import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortId, timestamp } from '@/lib/format';
import { param, queryOf } from '@/lib/read';
import { LIST_TARGET_TYPES, LOOKUP_TARGET_TYPES, REPORT_STATUSES } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure } from '../Panel';
import { checkedReasons } from '../queues/queue-read';
import { checkedReports, readReportSection, REPORT_PAGE_SIZE } from './report-read';

export const metadata: Metadata = { title: 'Reports' };

function statusPill(status: string): string {
  switch (status) {
    case 'OPEN':
    case 'REOPENED':
    case 'IN_REVIEW':
      return 'nx-pill-warning';
    case 'DECIDED':
    case 'CLOSED':
      return 'nx-pill-success';
    default:
      return 'nx-pill-neutral';
  }
}

/** Whether the content lookup can open this target. `MESSAGE` is never resolvable there. */
function lookupable(targetType: string): boolean {
  return (LOOKUP_TARGET_TYPES as readonly string[]).includes(targetType);
}

/**
 * The report browser: every report the caller's queues and opt-outs admit, newest first.
 *
 * `GET /moderation/reports` (`reports:report:read:any`). Metadata only — the server selects neither the
 * reporter's id nor their words, so neither can appear here; the words are on the case, behind the case read.
 * Each list read is audited server-side with the filters that were asked for.
 *
 * The filters are the server's closed sets: `status` is `WITHDRAWN` or a case status, `reason` comes from
 * `GET /reports/reasons`, and `targetType` is the list's target vocabulary. An unknown value is a `400`, which
 * renders in the panel rather than as an error page.
 */
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const status = param(raw.status);
  const reason = param(raw.reason);
  const targetType = param(raw.targetType);
  const cursor = param(raw.cursor);

  const [list, reasons] = await Promise.all([
    readReportSection(
      `/api/v1/moderation/reports${queryOf({
        status,
        reason,
        targetType,
        cursor,
        limit: String(REPORT_PAGE_SIZE),
      })}`,
      (raw) => checkedReports(raw, { status, reason, targetType }, cursor),
    ),
    readReportSection('/api/v1/reports/reasons', checkedReasons),
  ]);
  // The catch-all last, as the server's flag asks, rather than alphabetically among the specific reasons.
  const reasonOptions =
    reasons.status === 'ok'
      ? [...reasons.data].sort((a, b) => Number(a.isCatchAll) - Number(b.isCatchAll))
      : [];

  return (
    <>
      <h1 className="mb-16 text-xl">Reports</h1>
      <Panel
        title="Reports"
        description="Newest first. No reporter identity or reporter text. Reading this list is recorded in the audit trail."
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <div>
              <label htmlFor="status" className="nx-label">
                Status
              </label>
              <select id="status" name="status" className="nx-input" defaultValue={status ?? ''}>
                <option value="">Any</option>
                {REPORT_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {value === 'WITHDRAWN' ? 'Withdrawn' : `Case ${humanise(value).toLowerCase()}`}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="reason" className="nx-label">
                Reason
              </label>
              <select
                id="reason"
                name="reason"
                disabled={reasons.status !== 'ok'}
                className="nx-input"
                defaultValue={reason ?? ''}
              >
                <option value="">Any</option>
                {reasonOptions.map((option) => (
                  <option key={option.reason} value={option.reason}>
                    {humanise(option.reason)}
                  </option>
                ))}
                {/* A reason in the URL that the list did not return is kept selectable, so the form
                    shows what was actually filtered on. */}
                {reason && !reasonOptions.some((option) => option.reason === reason) ? (
                  <option value={reason}>{humanise(reason)}</option>
                ) : null}
              </select>
              {reasons.status !== 'ok' && reason ? (
                <input type="hidden" name="reason" value={reason} />
              ) : null}
            </div>
            <div>
              <label htmlFor="targetType" className="nx-label">
                Target type
              </label>
              <select
                id="targetType"
                name="targetType"
                className="nx-input"
                defaultValue={targetType ?? ''}
              >
                <option value="">Any</option>
                {LIST_TARGET_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {humanise(value)}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {reasons.status !== 'ok' ? (
          <p className="border-b border-border px-16 py-8 text-xs text-text-subtle">
            {reasons.status === 'forbidden'
              ? 'The reason catalogue is not available to this account.'
              : 'The reason catalogue could not be confirmed. Try again.'}{' '}
            The existing reason filter is preserved.
          </p>
        ) : null}
        {list.status !== 'ok' ? (
          <>
            <ReadFailure result={list} permission="reports:report:read:any" />
            {cursor && list.status === 'error' ? (
              <CursorPager
                path="/reports"
                params={{ status, reason, targetType, cursor }}
                nextCursor={null}
              />
            ) : null}
          </>
        ) : (
          <>
            {list.data.items.length === 0 ? (
              <Empty hint="Specialist queues your roles do not admit, and categories you have opted out of, are excluded by the server.">
                No visible reports match on this page.
              </Empty>
            ) : (
              <div className="overflow-x-auto">
                <table className="nx-table">
                  <caption className="sr-only">Reports</caption>
                  <thead>
                    <tr>
                      <th scope="col">Filed</th>
                      <th scope="col">Reason</th>
                      <th scope="col">Target</th>
                      <th scope="col">Subject</th>
                      <th scope="col">Case</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.data.items.map((report) => (
                      <tr key={report.reportId}>
                        <td className="text-xs">{timestamp(report.createdAt)}</td>
                        <td>{humanise(report.reason)}</td>
                        <td>
                          {lookupable(report.targetType) ? (
                            <Link
                              href={`/content${queryOf({
                                targetType: report.targetType,
                                targetId: report.targetId,
                              })}`}
                              className="nx-focusable rounded-sm text-accent-text underline"
                              title={report.targetId}
                            >
                              {humanise(report.targetType)} {shortId(report.targetId)}
                            </Link>
                          ) : (
                            <span title={report.targetId}>
                              {humanise(report.targetType)} {shortId(report.targetId)}
                            </span>
                          )}
                        </td>
                        <td>
                          {report.subjectUserId ? (
                            <Link
                              href={`/users/${report.subjectUserId}`}
                              className="nx-focusable rounded-sm text-accent-text underline"
                              title={report.subjectUserId}
                            >
                              {shortId(report.subjectUserId)}
                            </Link>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          {report.caseId ? (
                            <Link
                              href={`/cases/${report.caseId}`}
                              className="nx-focusable rounded-sm text-accent-text underline"
                              title={report.caseId}
                            >
                              {shortId(report.caseId)}
                            </Link>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          <span className={statusPill(report.status)}>
                            {humanise(report.status)}
                          </span>
                          {report.withdrawn && report.withdrawnAt ? (
                            <span className="block text-xs text-text-subtle">
                              {timestamp(report.withdrawnAt)}
                              {report.caseStatus
                                ? ` · case ${humanise(report.caseStatus).toLowerCase()}`
                                : ''}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <CursorPager
              path="/reports"
              params={{ status, reason, targetType, cursor }}
              nextCursor={list.data.nextCursor}
            />
          </>
        )}
      </Panel>
    </>
  );
}
