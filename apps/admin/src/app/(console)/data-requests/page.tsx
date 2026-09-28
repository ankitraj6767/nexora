import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortId, shortTimestamp, timestamp } from '@/lib/format';
import { param, queryOf, read } from '@/lib/read';
import type { DataRequest, DataRequestStatus, DataRequestType, Page } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure } from '../Panel';
import { RequestControls } from './RequestControls';

export const metadata: Metadata = { title: 'Data requests' };

const TYPES: DataRequestType[] = ['EXPORT', 'DELETION', 'CORRECTION', 'RESTRICTION', 'OBJECTION'];
const STATUSES: DataRequestStatus[] = [
  'RECEIVED',
  'VERIFIED',
  'IN_PROGRESS',
  'COMPLETED',
  'PARTIALLY_FULFILLED',
  'REJECTED',
  'CANCELLED',
];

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
  const list = await read<Page<DataRequest>>(
    `/api/v1/admin/data-requests${queryOf({ type, status, userId, cursor, limit: '50' })}`,
  );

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
                {TYPES.map((value) => (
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
                {STATUSES.map((value) => (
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
            No requests match.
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
                  {request.canCancel || request.canExpedite || request.canRerun ? (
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
            <CursorPager
              path="/data-requests"
              params={{ type, status, userId, cursor }}
              nextCursor={list.data.nextCursor}
            />
          </>
        )}
      </Panel>
    </>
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
