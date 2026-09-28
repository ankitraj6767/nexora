import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { shortId, timestamp } from '@/lib/format';
import { read } from '@/lib/read';
import type { DeadLetterDetail } from '@/lib/types';
import { Empty, Panel, ReadFailure } from '../../Panel';
import { ResolveControls } from '../ResolveControls';

export const metadata: Metadata = { title: 'Dead letter' };

/**
 * One dead letter: the failure, the payload, the outbox row's state, and the resolve controls.
 *
 * The payload is shown as the server parsed it and never interpreted. It may carry ids of accounts and
 * content, which is why it is here — one entry, one audited-permission read — and not on the list.
 */
export default async function DeadLetterPage({ params }: { params: Promise<{ entryId: string }> }) {
  const { entryId } = await params;
  const result = await read<DeadLetterDetail>(
    `/api/v1/admin/dead-letters/${encodeURIComponent(entryId)}`,
  );
  if (result.status === 'not-found') {
    notFound();
  }
  if (result.status !== 'ok') {
    return (
      <Panel title="Dead letter">
        <ReadFailure result={result} permission="admin:dead-letter:read" />
      </Panel>
    );
  }
  const { entry, payload, outboxRowExists, outboxPublished, outboxAttempts, replayable } =
    result.data;

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">
          <code>{entry.eventType}</code>
        </h1>
        {entry.resolvedAt ? (
          <span className="nx-pill-neutral">resolved</span>
        ) : (
          <span className="nx-pill-warning">unresolved</span>
        )}
        <Link href="/dead-letters" className="nx-btn-ghost ml-auto">
          Back to the queue
        </Link>
      </div>

      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0">
          <Panel title="Failure">
            <div className="space-y-12 p-16 text-sm">
              <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-surface-sunken p-12 text-xs text-danger">
                {entry.error ?? 'No error text was recorded.'}
              </pre>
              <p className="text-text-muted">
                {entry.consumerName ? (
                  <>
                    Failed in <code>{entry.consumerName}</code> after {entry.attempts} attempt(s).
                  </>
                ) : (
                  <>
                    Failed before reaching any handler, after {entry.attempts} attempt(s) — the
                    fault is on the producer side.
                  </>
                )}
              </p>
            </div>
          </Panel>

          <Panel title="Payload" description="As stored. Not interpreted by the console.">
            {payload === undefined || payload === null ? (
              <Empty hint="Either the stored payload could not be parsed as JSON, or none was kept.">
                No payload to show.
              </Empty>
            ) : (
              <pre className="max-h-[32rem] overflow-auto p-16 text-xs text-text">
                {JSON.stringify(payload, null, 2)}
              </pre>
            )}
          </Panel>

          {entry.resolvedAt ? null : (
            <Panel
              title="Resolve"
              description="Needs admin:dead-letter:resolve. Both are audited and keep your note on the entry."
            >
              <div className="p-16">
                <ResolveControls
                  entryId={entry.id}
                  eventType={entry.eventType}
                  consumerName={entry.consumerName}
                  replayable={replayable}
                  outboxRowExists={outboxRowExists}
                  outboxPublished={outboxPublished}
                />
              </div>
            </Panel>
          )}
        </div>

        <div className="min-w-0 space-y-24">
          <Panel title="Details">
            <dl className="grid gap-12 p-16 text-sm">
              <Field label="Entry">
                <code title={entry.id}>{entry.id}</code>
              </Field>
              <Field label="Original event">
                <code>{entry.originalEventId}</code>
              </Field>
              <Field label="Aggregate">
                {entry.aggregateType ? (
                  <>
                    {entry.aggregateType}{' '}
                    <span title={entry.aggregateId}>{shortId(entry.aggregateId)}</span>
                  </>
                ) : (
                  '—'
                )}
              </Field>
              <Field label="Failed">{timestamp(entry.createdAt)}</Field>
              <Field label="Outbox row">
                {outboxRowExists
                  ? `${outboxPublished ? 'published' : 'unpublished'}${outboxAttempts !== undefined ? `, ${outboxAttempts} attempt(s)` : ''}`
                  : 'gone'}
              </Field>
              {entry.resolvedAt ? (
                <>
                  <Field label="Resolved">
                    {timestamp(entry.resolvedAt)}
                    {entry.resolvedBy ? ` by ${shortId(entry.resolvedBy)}` : ''}
                  </Field>
                  <Field label="Resolution note">
                    <span className="whitespace-pre-wrap">{entry.resolutionNote ?? '—'}</span>
                  </Field>
                </>
              ) : null}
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
      <dd className="mt-2 break-all text-text">{children}</dd>
    </div>
  );
}
