import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortTimestamp } from '@/lib/format';
import { param, queryOf, read } from '@/lib/read';
import type { Announcement, AnnouncementStatus, Page } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure } from '../Panel';
import { AnnouncementForm } from './AnnouncementForm';
import { describeTarget, severityPillOf, statusPill } from './display';

export const metadata: Metadata = { title: 'Announcements' };

const STATUSES: AnnouncementStatus[] = ['ACTIVE', 'SCHEDULED', 'ENDED', 'WITHDRAWN'];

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
  const raw = await searchParams;
  const status = param(raw.status);
  const cursor = param(raw.cursor);
  const list = await read<Page<Announcement>>(
    `/api/v1/admin/announcements${queryOf({ status, cursor, limit: '50' })}`,
  );

  return (
    <>
      <h1 className="mb-16 text-xl">Announcements</h1>

      <Panel
        title="Announcements"
        description="Newest first. Shown to every viewer they target, signed in or not."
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
            {status ? `No ${status.toLowerCase()} announcements.` : 'No announcements yet.'}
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
            <CursorPager
              path="/announcements"
              params={{ status, cursor }}
              nextCursor={list.data.nextCursor}
            />
          </>
        )}
      </Panel>

      <Panel
        title="New announcement"
        description="Validated by the server: a critical notice cannot be dismissible, and a window runs at most a year."
      >
        <AnnouncementForm />
      </Panel>
    </>
  );
}
