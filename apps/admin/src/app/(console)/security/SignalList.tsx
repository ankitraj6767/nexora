import Link from 'next/link';
import { humanise, shortId, shortTimestamp } from '@/lib/format';
import type { SecuritySignal } from '@/lib/types';
import { SignalTriage } from './SignalTriage';

function statusPill(status: SecuritySignal['status']): string {
  return status === 'OPEN'
    ? 'nx-pill-warning'
    : status === 'ACKNOWLEDGED'
      ? 'nx-pill-danger'
      : 'nx-pill-neutral';
}

const score = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

/**
 * Signals as a list, each with its detector's detail and its triage controls.
 *
 * Shared by the security overview and the per-account review, which is why the subject link is optional —
 * on an account's own screen it would point at itself.
 */
export function SignalList({
  signals,
  linkSubject = true,
}: {
  signals: SecuritySignal[];
  linkSubject?: boolean;
}) {
  return (
    <ul className="divide-y divide-border">
      {signals.map((signal) => (
        <li key={signal.id} className="space-y-8 px-16 py-12 text-sm">
          <div className="flex flex-wrap items-center gap-8">
            <span className="font-medium text-text">{humanise(signal.type)}</span>
            <span className={statusPill(signal.status)}>{humanise(signal.status)}</span>
            <span className="nx-num text-text-muted" title="Detector score">
              score {score.format(signal.score)}
            </span>
            <span className="text-text-muted">
              ×{signal.occurrences} · <code className="text-xs">{signal.detector}</code>
            </span>
            {linkSubject && signal.subjectUserId ? (
              <Link
                href={`/security/accounts/${signal.subjectUserId}`}
                prefetch={false}
                className="nx-focusable rounded-sm text-accent-text underline"
                title={signal.subjectUserId}
              >
                account {shortId(signal.subjectUserId)}
              </Link>
            ) : !signal.subjectUserId ? (
              <span className="text-text-muted">{humanise(signal.subjectType)}</span>
            ) : null}
            <span className="ml-auto text-xs text-text-subtle">
              {shortTimestamp(signal.firstSeenAt)} → {shortTimestamp(signal.lastSeenAt)}
            </span>
          </div>
          {Object.keys(signal.detail).length > 0 ? (
            <dl className="flex flex-wrap gap-x-16 gap-y-4 text-xs text-text-muted">
              {Object.entries(signal.detail).map(([key, value]) => (
                <div key={key}>
                  <dt className="inline font-medium">{key}: </dt>
                  <dd className="inline">
                    <code>{value}</code>
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {signal.triageNote ? (
            <p className="text-xs text-text-muted">
              Triaged {shortTimestamp(signal.triagedAt)}
              {signal.triagedBy ? ` by ${shortId(signal.triagedBy)}` : ''}: {signal.triageNote}
            </p>
          ) : null}
          <details>
            <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
              Triage
            </summary>
            <div className="mt-8 rounded-md border border-border p-12">
              <SignalTriage signal={signal} />
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}
