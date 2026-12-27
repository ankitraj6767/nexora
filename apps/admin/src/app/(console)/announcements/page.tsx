import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortTimestamp } from '@/lib/format';
import { queryOf } from '@/lib/read';
import { announcementFilters, readAnnouncementList, STATUSES } from './list-read';
import { Empty, Panel, ReadFailure } from '../Panel';
import { AnnouncementForm } from './AnnouncementForm';
import { describeTarget, severityPillOf, statusPill } from './display';

export const metadata: Metadata = { title: 'Announcements' };

/**
 * Platform announcements: the list, a status filter, and the composer.
 *
 * Everything here is `admin:announcement:write` (OPERATIONS_ADMIN, ADMIN, SUPER_ADMIN) — the route has no
 * separate read permission, so a role that cannot write cannot list either, and the refusal names that
 * one permission.
 *
 * Status is derived by the server from the window and `withdrawnAt`, so a scheduled notice becomes active
 * on its own; this list is a snapshot at render time.
 */
export default async function AnnouncementsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = announcementFilters(await searchParams);
  if (!filters)
    return (
      <>
        <h1 className="mb-16 text-xl">Announcements</h1>
        <p role="alert" className="mb-16 text-sm text-danger">
          The selected announcement filters or page are invalid. No announcements were requested.
        </p>
        <Link href="/announcements" prefetch={false} className="nx-btn-ghost">
          Review all announcements
        </Link>
      </>
    );
  const { status, cursor } = filters;
  const list = await readAnnouncementList(filters);
  return (
    <>
      <h1 className="mb-16 text-xl">Announcements</h1>

      <Panel
        title="Announcements"
        description="Newest first. Status and targeting are snapshots from the server."
        action={
          <form method="GET" className="flex items-end gap-8">
            <div>
              <label htmlFor="status" className="nx-label">
                Status
              </label>
              <select id="status" name="status" className="nx-input" defaultValue={status ?? ''}>
                <option value="">All</option>
                {STATUSES.map((value) => (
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
        {list.status !== 'ok' ? (
          <ReadFailure result={list} permission="admin:announcement:write" />
        ) : list.data.items.length === 0 ? (
          <Empty hint={status ? 'Clear the status filter to see every announcement.' : undefined}>
            {status
              ? `No ${status.toLowerCase()} announcements were returned on this page.`
              : 'No announcements were returned on this page.'}
          </Empty>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="nx-table">
                <caption className="sr-only">Announcements</caption>
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Severity</th>
                    <th scope="col">Status</th>
                    <th scope="col">Targets</th>
                    <th scope="col">Window</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((item) => (
                    <tr key={item.id}>
                      <th scope="row" className="font-medium">
                        <Link
                          href={`/announcements/${item.id}`}
                          prefetch={false}
                          className="nx-focusable rounded-sm text-accent-text underline"
                        >
                          {item.title}
                        </Link>
                      </th>
                      <td>
                        <span className={severityPillOf(item.severity)}>
                          {humanise(item.severity)}
                        </span>
                      </td>
                      <td>
                        <span className={statusPill(item.status)}>{humanise(item.status)}</span>
                      </td>
                      <td className="text-xs text-text-muted">{describeTarget(item)}</td>
                      <td className="text-xs text-text-muted">
                        {shortTimestamp(item.startsAt)} →{' '}
                        {item.endsAt ? shortTimestamp(item.endsAt) : 'open'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {cursor !== undefined || (list.status === 'ok' && list.data.nextCursor) ? (
          <nav
            aria-label="Announcement pagination"
            className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
          >
            {cursor !== undefined ? (
              <Link
                href={`/announcements${queryOf({ status })}`}
                prefetch={false}
                className="nx-btn-ghost"
              >
                Back to the first page
              </Link>
            ) : null}
            {list.status === 'ok' && list.data.nextCursor ? (
              <Link
                href={`/announcements${queryOf({ status, cursor: list.data.nextCursor })}`}
                prefetch={false}
                className="nx-btn-secondary ml-auto"
              >
                Next page
              </Link>
            ) : null}
          </nav>
        ) : null}
      </Panel>

      {list.status === 'ok' ? (
        <Panel
          title="New announcement"
          description="Validated by the server: a critical notice cannot be dismissible, and a window runs at most a year."
        >
          <AnnouncementForm />
        </Panel>
      ) : null}
    </>
  );
}
