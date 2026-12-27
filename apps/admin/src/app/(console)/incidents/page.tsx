import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, shortTimestamp } from '@/lib/format';
import { queryOf } from '@/lib/read';
import { incidentFilters, readIncidents, FILTERS } from './list-read';
import { Empty, Panel, ReadFailure } from '../Panel';
import { IncidentForm } from './IncidentForm';
import { duration, severityPill, statusPill } from './display';

export const metadata: Metadata = { title: 'Incidents' };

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
  const filters = incidentFilters(await searchParams);
  if (!filters)
    return (
      <>
        <h1 className="mb-16 text-xl">Incidents</h1>
        <p role="alert" className="mb-16 text-sm text-danger">
          The selected incident filters or page are invalid. No incidents were requested.
        </p>
        <Link href="/incidents" prefetch={false} className="nx-btn-ghost">
          Review all incidents
        </Link>
      </>
    );
  const { status, cursor } = filters;
  const list = await readIncidents(filters);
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
            {status
              ? `No ${humanise(status).toLowerCase()} incidents were returned on this page.`
              : 'No incidents were returned on this page.'}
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
                          prefetch={false}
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
          </>
        )}
        {cursor !== undefined || (list.status === 'ok' && list.data.nextCursor) ? (
          <nav
            aria-label="Incident pagination"
            className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
          >
            {cursor !== undefined ? (
              <Link
                href={`/incidents${queryOf({ status })}`}
                prefetch={false}
                className="nx-btn-ghost"
              >
                Back to the first page
              </Link>
            ) : null}
            {list.status === 'ok' && list.data.nextCursor ? (
              <Link
                href={`/incidents${queryOf({ status, cursor: list.data.nextCursor })}`}
                prefetch={false}
                className="nx-btn-secondary ml-auto"
              >
                Next page
              </Link>
            ) : null}
          </nav>
        ) : null}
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
