import type { Metadata } from 'next';
import Link from 'next/link';
import { shortTimestamp } from '@/lib/format';
import { queryOf } from '@/lib/read';
import { reportCursor, readReportList } from './list-read';
import { Empty, Panel, ReadFailure } from '../Panel';
import { GenerateReportForm } from './GenerateReportForm';
import { periodDefaults, periodText, reportStatusLabel, reportStatusPill } from './display';

export const metadata: Metadata = { title: 'Transparency reports' };

const PERMISSION = 'admin:transparency-report:write';

/**
 * Transparency reports: drafts and published reports, newest first, and the form that generates one.
 *
 * Everything here is `admin:transparency-report:write` (`TRUST_SAFETY_ADMIN`, `ADMIN`, `SUPER_ADMIN`);
 * the list has no separate read permission, so a role that cannot generate cannot list either, and the
 * refusal names that one permission.
 *
 * A report is a stored snapshot, not a live query: generating again for the same period makes a new
 * draft, and a published report never changes after the fact.
 */
export default async function TransparencyReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const cursor = reportCursor((await searchParams).cursor);
  const list = await readReportList(cursor);
  const defaults = periodDefaults();

  return (
    <>
      <h1 className="mb-16 text-xl">Transparency reports</h1>

      <Panel
        title="Reports"
        description="Drafts and published reports, newest first. Every figure is an aggregate; any count under the threshold is withheld."
      >
        {list.status !== 'ok' ? (
          <ReadFailure result={list} permission={PERMISSION} />
        ) : list.data.items.length === 0 ? (
          <Empty hint={cursor ? undefined : 'Generate a draft below for a completed period.'}>
            No transparency reports were returned on this page.
          </Empty>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="nx-table">
                <caption className="sr-only">Transparency reports</caption>
                <thead>
                  <tr>
                    <th scope="col">Period (UTC, inclusive)</th>
                    <th scope="col">Status</th>
                    <th scope="col">Generated</th>
                    <th scope="col">Published</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((item) => (
                    <tr key={item.id}>
                      <th scope="row" className="font-medium">
                        <Link
                          href={`/transparency-reports/${item.id}`}
                          prefetch={false}
                          className="nx-focusable rounded-sm text-accent-text underline"
                        >
                          {periodText(item.periodStart, item.periodEnd)}
                        </Link>
                      </th>
                      <td>
                        <span className={reportStatusPill(item.status)}>
                          {reportStatusLabel(item.status)}
                        </span>
                      </td>
                      <td className="text-xs text-text-muted">
                        {shortTimestamp(item.generatedAt)}
                      </td>
                      <td className="text-xs text-text-muted">
                        {item.publishedAt ? shortTimestamp(item.publishedAt) : 'Not published'}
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
            aria-label="Report pagination"
            className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
          >
            {cursor !== undefined ? (
              <Link href="/transparency-reports" prefetch={false} className="nx-btn-ghost">
                Back to the first page
              </Link>
            ) : null}
            {list.status === 'ok' && list.data.nextCursor ? (
              <Link
                href={`/transparency-reports${queryOf({ cursor: list.data.nextCursor })}`}
                prefetch={false}
                className="nx-btn-secondary ml-auto"
              >
                Next page
              </Link>
            ) : null}
          </nav>
        ) : null}
      </Panel>

      {/* The same native permission gates generation; unknown list state is not an authorization receipt. */}
      {list.status !== 'ok' ? null : (
        <Panel
          title="Generate a draft"
          description="Both days are included, as UTC calendar days. The period must have finished and can cover at most 366 days. A draft is visible to staff only until it is published."
        >
          <GenerateReportForm
            defaultStart={defaults.start}
            defaultEnd={defaults.end}
            latestEnd={defaults.latestEnd}
          />
        </Panel>
      )}
    </>
  );
}
