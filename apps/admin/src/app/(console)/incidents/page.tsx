import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortTimestamp } from '@/lib/format';
import { param, queryOf, read } from '@/lib/read';
import type { Incident, Page } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure } from '../Panel';
import { IncidentForm } from './IncidentForm';
import { duration, severityPill, statusPill } from './display';

export const metadata: Metadata = { title: 'Incidents' };

const FILTERS = [
  { value: 'UNRESOLVED', label: 'Unresolved' },
  { value: 'OPEN', label: 'Open' },
  { value: 'MITIGATED', label: 'Mitigated' },
  { value: 'RESOLVED', label: 'Resolved' },
] as const;

/**
 * The system incident log: what is broken, how badly, and where it stands.
 *
 * Reading needs `admin:incident:read`, which every staff role holds — "is something already declared" is the
 * first question anybody on call asks. Opening and updating need `admin:incident:write` (`OPERATIONS_ADMIN`,
 * `ADMIN`, `SUPER_ADMIN`); the form is shown to every reader and a refusal names that permission. There is no
 * delete: an incident opened in error is resolved with a summary saying so.
 */
export default async function IncidentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const status = param(raw.status);
  const cursor = param(raw.cursor);
  const list = await read<Page<Incident>>(
    `/api/v1/admin/incidents${queryOf({ status, cursor, limit: '50' })}`,
  );
  return (
    <>
      <h1 className="mb-16 text-xl">Incidents</h1>
      <Panel
        title="Incident log"
        description="Newest start first. Durations run to resolution, or to now while unresolved."
        action={
          <form method="GET" className="flex items-end gap-8">
            <div>
              <label htmlFor="status" className="nx-label">
                Status
              </label>
              <select id="status" name="status" className="nx-input" defaultValue={status ?? ''}>
                <option value="">All</option>
                {FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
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
          <ReadFailure result={list} permission="admin:incident:read" />
        ) : list.data.items.length === 0 ? (
          <Empty hint={status ? 'Clear the status filter to see every incident.' : undefined}>
            {status ? `No ${humanise(status).toLowerCase()} incidents.` : 'No incidents recorded.'}
          </Empty>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="nx-table">
                <caption className="sr-only">Incidents</caption>
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Severity</th>
                    <th scope="col">Status</th>
                    <th scope="col">Started</th>
                    <th scope="col">Duration</th>
                    <th scope="col">Runbook</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((item) => (
                    <tr key={item.id}>
                      <th scope="row" className="font-medium">
                        <Link
                          href={`/incidents/${item.id}`}
                          className="nx-focusable rounded-sm text-accent-text underline"
                        >
                          {item.title}
                        </Link>
                      </th>
                      <td>
                        <span className={severityPill(item.severity)}>{item.severity}</span>
                      </td>
                      <td>
                        <span className={statusPill(item.status)}>{humanise(item.status)}</span>
                      </td>
                      <td className="text-xs text-text-muted">{shortTimestamp(item.startedAt)}</td>
                      <td className="nx-num text-xs">
                        {duration(item.startedAt, item.resolvedAt)}
                        {item.resolvedAt ? '' : ' so far'}
                      </td>
                      <td className="text-xs">{item.runbookId ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CursorPager
              path="/incidents"
              params={{ status, cursor }}
              nextCursor={list.data.nextCursor}
            />
          </>
        )}
      </Panel>
      <Panel
        title="Open an incident"
        description="Needs admin:incident:write. Audited, and readable by every staff role."
      >
        <IncidentForm />
      </Panel>
    </>
  );
}
