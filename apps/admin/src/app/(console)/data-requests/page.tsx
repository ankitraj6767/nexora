import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortId, shortTimestamp, timestamp } from '@/lib/format';
import { param } from '@/lib/read';
import type { DataRequestStatus } from '@/lib/types';
import { Empty, Panel, ReadFailure } from '../Panel';
import { RequestControls } from './RequestControls';
import { eligible } from './request-receipt';
import { readRequestList, REQUEST_TYPES, REQUEST_STATUSES } from './request-list-read';

export const metadata: Metadata = { title: 'Data requests' };

function statusPill(status: DataRequestStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'nx-pill-success';
    case 'PARTIALLY_FULFILLED':
    case 'IN_PROGRESS':
    case 'VERIFIED':
      return 'nx-pill-warning';
    case 'REJECTED':
      return 'nx-pill-danger';
    default:
      return 'nx-pill-neutral';
  }
}

/**
 * Export and deletion requests (and the other data-subject rights), for staff.
 *
 * Lifecycle only, never content: no export file, no data. `admin:data-request:execute` for every route,
 * and even the list is audited — who looked at which account's requests is itself recorded.
 */
export default async function DataRequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const type = param(raw.type);
  const status = param(raw.status);
  const userId = param(raw.userId);
  const cursor = param(raw.cursor);
  const filters = { type, status, userId };
  const list = await readRequestList(filters, cursor);

  return (
    <>
      <h1 className="mb-16 text-xl">Data requests</h1>

      <Panel
        title="Requests"
        description="Newest first. Reading this list is recorded in the audit trail."
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <div>
              <label htmlFor="type" className="nx-label">
                Type
              </label>
              <select id="type" name="type" className="nx-input" defaultValue={type ?? ''}>
                <option value="">Any</option>
                {type && !(REQUEST_TYPES as readonly string[]).includes(type) ? (
                  <option value={type} disabled>
                    Invalid type
                  </option>
                ) : null}
                {REQUEST_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {humanise(value)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="status" className="nx-label">
                Status
              </label>
              <select id="status" name="status" className="nx-input" defaultValue={status ?? ''}>
                <option value="">Any</option>
                {status && !(REQUEST_STATUSES as readonly string[]).includes(status) ? (
                  <option value={status} disabled>
                    Invalid status
                  </option>
                ) : null}
                {REQUEST_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {humanise(value)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="userId" className="nx-label">
                Account id
              </label>
              <input
                id="userId"
                name="userId"
                className="nx-input"
                defaultValue={userId ?? ''}
                placeholder="any"
              />
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {list.status !== 'ok' ? (
          <ReadFailure result={list} permission="admin:data-request:execute" />
        ) : list.data.items.length === 0 ? (
          <Empty hint="Requests are made by account holders from their privacy settings.">
            No requests available on this page.
          </Empty>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {list.data.items.map((request) => (
                <li key={request.id} className="space-y-8 px-16 py-12 text-sm">
                  <div className="flex flex-wrap items-center gap-8">
                    <span className="font-medium text-text">{humanise(request.type)}</span>
                    <span className={statusPill(request.status)}>{humanise(request.status)}</span>
                    <span className="text-text-muted">
                      for{' '}
                      <Link
                        href={`/users/${request.userId}`}
                        prefetch={false}
                        className="nx-focusable rounded-sm text-accent-text underline"
                        title={request.userId}
                      >
                        {shortId(request.userId)}
                      </Link>
                    </span>
                    <time className="ml-auto text-xs text-text-subtle" dateTime={request.createdAt}>
                      {timestamp(request.createdAt)}
                    </time>
                  </div>
                  <dl className="flex flex-wrap gap-x-16 gap-y-4 text-xs text-text-muted">
                    {request.graceEndsAt ? (
                      <Item label="Grace ends">{shortTimestamp(request.graceEndsAt)}</Item>
                    ) : null}
                    {request.startedAt ? (
                      <Item label="Started">{shortTimestamp(request.startedAt)}</Item>
                    ) : null}
                    {request.completedAt ? (
                      <Item label="Completed">{shortTimestamp(request.completedAt)}</Item>
                    ) : null}
                    {request.type === 'EXPORT' ? (
                      <Item label="Export file">
                        {request.exportAvailable
                          ? `available until ${shortTimestamp(request.exportExpiresAt)}`
                          : 'not available'}
                      </Item>
                    ) : null}
                  </dl>
                  {request.failureReason ? (
                    <p className="rounded-md bg-danger-subtle px-12 py-8 text-xs text-danger">
                      {request.failureReason}
                    </p>
                  ) : null}
                  {eligible(request, 'cancel') ||
                  eligible(request, 'expedite') ||
                  eligible(request, 'rerun') ? (
                    <details>
                      <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                        Actions
                      </summary>
                      <div className="mt-8 rounded-md border border-border p-12">
                        <RequestControls request={request} />
                      </div>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        )}
        {list.status !== 'forbidden' ? (
          <RequestPager
            filters={filters}
            cursor={cursor}
            next={list.status === 'ok' ? list.data.nextCursor : null}
          />
        ) : null}
      </Panel>
    </>
  );
}
function RequestPager({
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
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);
  return (
    <nav
      aria-label="Request pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <form action="/data-requests" method="get">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {next ? (
        <form action="/data-requests" method="get" className="ml-auto">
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

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="inline font-medium">{label}: </dt>
      <dd className="inline">{children}</dd>
    </div>
  );
}
