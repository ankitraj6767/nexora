import type { Metadata } from 'next';
import Link from 'next/link';
import { exactCount, humanise, severityPill, shortId, timestamp } from '@/lib/format';
import { param } from '@/lib/read';
import { CASE_STATUSES, LIST_TARGET_TYPES } from '@/lib/types';
import { Empty, Panel, ReadFailure } from '../Panel';
import { checkedReasons, readQueueSection } from '../queues/queue-read';
import { CASE_BROWSE_LIMIT, readCaseBrowse } from './case-browse-read';

export const metadata: Metadata = { title: 'Case browser' };
export default async function CasesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const status = param(raw.status),
    reason = param(raw.reason),
    targetType = param(raw.targetType),
    targetId = param(raw.targetId),
    subjectUserId = param(raw.subjectUserId),
    cursor = param(raw.cursor);
  const filters = { status, reason, targetType, targetId, subjectUserId };
  const [list, reasons] = await Promise.all([
    readCaseBrowse(filters, cursor),
    readQueueSection('/api/v1/reports/reasons', checkedReasons),
  ]);
  const reasonOptions =
    reasons.status === 'ok'
      ? [...reasons.data].sort((a, b) => Number(a.isCatchAll) - Number(b.isCatchAll))
      : [];
  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">Case browser</h1>
        <a href="/queues" className="nx-btn-ghost ml-auto">
          Moderation queues
        </a>
      </div>
      <Panel
        title="Browse cases"
        description="Newest first. These are case metadata available to browse under your current queue and wellbeing scope. Opening a case runs separate current access and evidence checks; the list does not grant permission to claim or decide. Every read is audited."
      >
        <form
          action="/cases"
          method="get"
          className="flex flex-wrap items-end gap-8 border-b border-border p-16"
        >
          <div>
            <label htmlFor="status" className="nx-label">
              Status
            </label>
            <select id="status" name="status" className="nx-input" defaultValue={status ?? ''}>
              <option value="">Any</option>
              {status && !(CASE_STATUSES as readonly string[]).includes(status) ? (
                <option value={status}>Invalid status</option>
              ) : null}
              {CASE_STATUSES.map((v) => (
                <option key={v} value={v}>
                  {humanise(v)}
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
              className="nx-input"
              disabled={reasons.status !== 'ok'}
              defaultValue={reason ?? ''}
            >
              <option value="">Any</option>
              {reason && !reasonOptions.some((v) => v.reason === reason) ? (
                <option value={reason}>Selected reason unavailable</option>
              ) : null}
              {reasonOptions.map((v) => (
                <option key={v.reason} value={v.reason}>
                  {humanise(v.reason)}
                </option>
              ))}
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
              {targetType && !(LIST_TARGET_TYPES as readonly string[]).includes(targetType) ? (
                <option value={targetType}>Invalid target type</option>
              ) : null}
              {LIST_TARGET_TYPES.map((v) => (
                <option key={v} value={v}>
                  {humanise(v)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="targetId" className="nx-label">
              Known target id
            </label>
            <input
              id="targetId"
              name="targetId"
              className="nx-input"
              defaultValue={targetId ?? ''}
              placeholder="optional; requires type"
            />
          </div>
          <div>
            <label htmlFor="subjectUserId" className="nx-label">
              Known subject account id
            </label>
            <input
              id="subjectUserId"
              name="subjectUserId"
              className="nx-input"
              defaultValue={subjectUserId ?? ''}
              placeholder="optional"
            />
          </div>
          <button type="submit" className="nx-btn-secondary">
            Filter
          </button>
          <Link href="/cases" prefetch={false} className="nx-btn-ghost">
            Clear filters
          </Link>
        </form>
        {reasons.status !== 'ok' ? (
          <p className="px-16 py-8 text-xs text-text-muted">
            The native reason catalogue is unavailable. Existing reason selection is retained; clear
            filters explicitly to remove it.
          </p>
        ) : null}
        {list.status !== 'ok' ? (
          <ReadFailure result={list} permission="moderation:case:read" />
        ) : list.data.items.length === 0 ? (
          <Empty hint="Specialist queues your roles do not admit and opted-out categories are excluded by the server.">
            No visible cases match on this page.
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="nx-table">
              <caption className="sr-only">Case browser results</caption>
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Opened</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Target type</th>
                  <th scope="col">Queue</th>
                  <th scope="col">Status</th>
                  <th scope="col">Reporter count</th>
                  <th scope="col">Deadline</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((r) => (
                  <tr key={r.caseId}>
                    <th scope="row">
                      <a
                        href={'/cases/' + encodeURIComponent(r.caseId)}
                        className="nx-focusable rounded-sm text-accent-text underline"
                      >
                        Open case {shortId(r.caseId)}
                      </a>
                    </th>
                    <td className="text-xs">{timestamp(r.createdAt)}</td>
                    <td>
                      {humanise(r.reason)}{' '}
                      <span className={severityPill(r.severity)}>severity {r.severity}</span>
                      {r.escalated ? <span className="nx-pill-danger ml-4">escalated</span> : null}
                    </td>
                    <td>{r.targetType ? humanise(r.targetType) : 'Not available'}</td>
                    <td>{r.queueName}</td>
                    <td>{humanise(r.status)}</td>
                    <td>{exactCount(r.distinctReporters)}</td>
                    <td>
                      <span className={r.overdue ? 'nx-pill-danger' : 'nx-pill-neutral'}>
                        {r.overdue ? 'Overdue' : 'Due'} · {timestamp(r.slaDeadline)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="px-16 py-8 text-xs text-text-muted">
              {list.data.items.length} of up to {CASE_BROWSE_LIMIT} visible rows on this page; no
              global total is provided.
            </p>
          </div>
        )}
        {list.status !== 'forbidden' ? (
          <BrowsePager
            filters={filters}
            cursor={cursor}
            next={list.status === 'ok' ? list.data.nextCursor : null}
          />
        ) : null}
      </Panel>
    </>
  );
}
function BrowsePager({
  filters,
  cursor,
  next,
}: {
  filters: Record<string, string | undefined>;
  cursor?: string;
  next: string | null;
}) {
  if (!cursor && !next) return null;
  const fields = Object.entries(filters)
    .filter(([, v]) => v !== undefined)
    .map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);
  return (
    <nav
      aria-label="Case browser pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <form action="/cases" method="get">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {next ? (
        <form action="/cases" method="get" className="ml-auto">
          {fields}
          <input type="hidden" name="cursor" value={next} />
          <button type="submit" className="nx-btn-secondary">
            Next page
          </button>
        </form>
      ) : null}
    </nav>
  );
}
