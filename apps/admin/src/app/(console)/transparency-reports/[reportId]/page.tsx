import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { shortId, timestamp } from '@/lib/format';
import { read } from '@/lib/read';
import type { TransparencyReport } from '@/lib/types';
import { Panel, ReadFailure } from '../../Panel';
import { PublishReport } from '../PublishReport';
import { ReportBody } from '../ReportBody';
import { periodText, reportStatusLabel, reportStatusPill } from '../display';

export const metadata: Metadata = { title: 'Transparency report' };

/**
 * One report: every section of the stored snapshot, who generated it, and — for a draft — the publish
 * control.
 *
 * A published report renders without the control: publishing is idempotent on the server, so the button
 * would do nothing, and a control that does nothing is a fake button.
 */
export default async function TransparencyReportPage({
  params,
}: {
  params: Promise<{ reportId: string }>;
}) {
  const { reportId } = await params;
  const result = await read<TransparencyReport>(
    `/api/v1/admin/transparency-reports/${encodeURIComponent(reportId)}`,
  );
  if (result.status === 'not-found') {
    notFound();
  }
  if (result.status !== 'ok') {
    return (
      <Panel title="Transparency report">
        <ReadFailure result={result} permission="admin:transparency-report:write" />
      </Panel>
    );
  }
  const report = result.data;
  const period = periodText(report.periodStart, report.periodEnd);
  const draft = report.status === 'DRAFT';

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">Transparency report: {period}</h1>
        <span className={reportStatusPill(report.status)}>{reportStatusLabel(report.status)}</span>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- The protected list needs a document navigation, not the App Router transition that can leave the detail view mounted. */}
        <a href="/transparency-reports" className="nx-btn-ghost ml-auto">
          All reports
        </a>
      </div>

      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0">
          <p className="mb-16 text-sm text-text-muted">
            Aggregate counts for {report.periodStart} to {report.periodEnd} (UTC, both days
            included). Any count under {report.suppressionThreshold} is withheld and shown as{' '}
            <code className="rounded-sm bg-surface-sunken px-4 py-2">
              &lt;{report.suppressionThreshold}
            </code>
            , exactly as the public copy shows it.
          </p>
          <ReportBody body={report.body} />
        </div>

        <div className="min-w-0 space-y-24">
          <Panel title="Details">
            <dl className="grid gap-12 p-16 text-sm">
              <Field label="Status">{reportStatusLabel(report.status)}</Field>
              <Field label="Period">
                {report.periodStart} → {report.periodEnd}
              </Field>
              <Field label="Suppression threshold">
                Counts under {report.suppressionThreshold}
              </Field>
              <Field label="Generated">
                {timestamp(report.generatedAt)} by{' '}
                <span title={report.generatedBy}>{shortId(report.generatedBy)}</span>
              </Field>
              <Field label="Published">
                {report.publishedAt ? (
                  <>
                    {timestamp(report.publishedAt)}
                    {report.publishedBy ? (
                      <>
                        {' '}
                        by <span title={report.publishedBy}>{shortId(report.publishedBy)}</span>
                      </>
                    ) : null}
                  </>
                ) : (
                  'Not published — visible to staff only'
                )}
              </Field>
            </dl>
          </Panel>

          {draft ? (
            <div className="nx-danger-zone space-y-12">
              <h2 className="text-base font-semibold text-text">Publish</h2>
              <p className="text-sm text-text-muted">
                Publishing makes this report public to everyone and cannot be undone.
              </p>
              <PublishReport report={report} period={period} />
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</dt>
      <dd className="mt-2 text-text">{children}</dd>
    </div>
  );
}
