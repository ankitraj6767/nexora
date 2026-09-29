import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { humanise, shortId, timestamp } from '@/lib/format';
import { read } from '@/lib/read';
import type { Incident } from '@/lib/types';
import { Panel, ReadFailure } from '../../Panel';
import { IncidentForm } from '../IncidentForm';
import { duration, severityPill, statusPill } from '../display';

export const metadata: Metadata = { title: 'Incident' };

/**
 * One incident: its record and timeline, and the edit form (status, severity, summary, runbook).
 *
 * The history of changes is on the audit trail (`admin.incident.*` actions), not here: this row is the
 * current state.
 */
export default async function IncidentPage({
  params,
}: {
  params: Promise<{ incidentId: string }>;
}) {
  const { incidentId } = await params;
  const result = await read<Incident>(`/api/v1/admin/incidents/${encodeURIComponent(incidentId)}`);
  if (result.status === 'not-found') {
    notFound();
  }
  if (result.status !== 'ok') {
    return (
      <Panel title="Incident">
        <ReadFailure result={result} permission="admin:incident:read" />
      </Panel>
    );
  }
  const item = result.data;
  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">{item.title}</h1>
        <span className={severityPill(item.severity)}>{item.severity}</span>
        <span className={statusPill(item.status)}>{humanise(item.status)}</span>
        <Link href="/incidents" className="nx-btn-ghost ml-auto">
          All incidents
        </Link>
      </div>
      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0 space-y-24">
          <Panel title="Summary">
            <div className="p-16 text-sm">
              {item.summary ? (
                <p className="whitespace-pre-wrap text-text">{item.summary}</p>
              ) : (
                <p className="text-text-muted">No summary yet.</p>
              )}
            </div>
          </Panel>
          <Panel
            title="Update"
            description="Needs admin:incident:write. Every field shown is saved; the status sets its own times."
          >
            <IncidentForm existing={item} />
          </Panel>
        </div>
        <div className="min-w-0">
          <Panel title="Timeline">
            <dl className="grid gap-12 p-16 text-sm">
              <Field label="Started">{timestamp(item.startedAt)}</Field>
              <Field label="Mitigated">
                {item.mitigatedAt
                  ? `${timestamp(item.mitigatedAt)} (after ${duration(item.startedAt, item.mitigatedAt)})`
                  : 'Not yet'}
              </Field>
              <Field label="Resolved">
                {item.resolvedAt
                  ? `${timestamp(item.resolvedAt)} (after ${duration(item.startedAt, item.resolvedAt)})`
                  : 'Not yet'}
              </Field>
              <Field label="Runbook">{item.runbookId ?? 'None linked'}</Field>
              <Field label="Opened">
                {timestamp(item.createdAt)} by{' '}
                <span title={item.createdBy}>{shortId(item.createdBy)}</span>
              </Field>
              <Field label="Last updated">
                {timestamp(item.updatedAt)} by{' '}
                <span title={item.updatedBy}>{shortId(item.updatedBy)}</span>
              </Field>
            </dl>
          </Panel>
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
