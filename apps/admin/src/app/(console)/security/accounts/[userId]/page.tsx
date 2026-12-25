import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { humanise, shortId, timestamp } from '@/lib/format';
import { isUuid } from '@/lib/validate';
import { param, queryOf, read } from '@/lib/read';
import type { AccountRisk, Page, SecuritySignal } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure } from '../../../Panel';
import { SignalList } from '../../SignalList';
import { RiskControls } from './RiskControls';
import { riskView } from '../../risk-receipt';

export const metadata: Metadata = { title: 'Account risk' };

const points = new Intl.NumberFormat('en', { maximumFractionDigits: 1, signDisplay: 'always' });

/**
 * One account's risk: score, computed and effective trust level, the factors behind the score, any live
 * override, and the account's signals.
 *
 * <h2>A page of its own, not a panel on the account screen</h2>
 * `GET /admin/security/accounts/{id}/risk` is an audited read. Folding it into the account screen would
 * write an audit row every time anybody opened an account for any reason, which buries the reads that
 * were actually about risk. The account screen links here instead, so opening this is the recorded act.
 */
export default async function AccountRiskPage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { userId } = await params;
  if (!isUuid(userId)) {
    notFound();
  }
  const cursor = param((await searchParams).cursor);
  const [risk, signals] = await Promise.all([
    read<AccountRisk>(`/api/v1/admin/security/accounts/${encodeURIComponent(userId)}/risk`),
    read<Page<SecuritySignal>>(
      `/api/v1/admin/security/signals${queryOf({ subjectUserId: userId, cursor, limit: '25' })}`,
    ),
  ]);

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">Account risk</h1>
        <code className="text-sm text-text-muted">{userId}</code>
        <div className="ml-auto flex gap-8">
          <Link href={`/users/${userId}`} className="nx-btn-ghost">
            Open account
          </Link>
          <Link href="/security" className="nx-btn-ghost">
            Security review
          </Link>
        </div>
      </div>

      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0">
          <Panel
            title="Score"
            description={
              risk.status === 'ok' && risk.data.computedAt
                ? `Computed ${timestamp(risk.data.computedAt)}${risk.data.stale ? ' — stale, recompute for a current figure' : ''}`
                : undefined
            }
          >
            {risk.status !== 'ok' ? (
              <ReadFailure
                result={risk}
                permission="security:alert:read"
                notFound="No such account."
              />
            ) : (
              <div className="space-y-16 p-16">
                <dl className="grid gap-12 text-sm sm:grid-cols-4">
                  <Field label="Score">
                    <span className="nx-num text-2xl font-semibold">{risk.data.score}</span>
                  </Field>
                  <Field label="Computed level">{risk.data.computedLevel}</Field>
                  <Field label="Effective level">
                    <span
                      className={
                        risk.data.effectiveLevel === 'TR' ? 'nx-pill-danger' : 'nx-pill-neutral'
                      }
                    >
                      {risk.data.effectiveLevel}
                    </span>
                  </Field>
                  <Field label="Signals counted">{risk.data.signalCount}</Field>
                </dl>
                <p className="text-xs text-text-subtle">
                  Thresholds: restricted at {risk.data.thresholds.restricted}, low at{' '}
                  {risk.data.thresholds.low}; T2 up to {risk.data.thresholds.t2MaxScore}, T3 up to{' '}
                  {risk.data.thresholds.t3MaxScore}.
                </p>
                {risk.data.factors.length === 0 ? (
                  <Empty>No factors contribute to this score.</Empty>
                ) : (
                  <table className="nx-table">
                    <caption className="sr-only">Factors behind the score</caption>
                    <thead>
                      <tr>
                        <th scope="col">Factor</th>
                        <th scope="col">Points</th>
                        <th scope="col">Evidence</th>
                      </tr>
                    </thead>
                    <tbody>
                      {risk.data.factors.map((factor) => (
                        <tr key={factor.code}>
                          <td>{humanise(factor.code)}</td>
                          <td className="nx-num">{points.format(factor.points)}</td>
                          <td className="nx-num">{factor.evidence}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {risk.data.override ? (
                  <div className="rounded-md border border-border bg-surface-sunken p-12 text-sm">
                    <p className="font-medium text-text">
                      Pinned at {risk.data.override.trustLevel} until{' '}
                      {timestamp(risk.data.override.expiresAt)}
                    </p>
                    <p className="mt-4 text-text-muted">{risk.data.override.reason}</p>
                    <p className="mt-4 text-xs text-text-subtle">
                      Set {timestamp(risk.data.override.createdAt)} by{' '}
                      {shortId(risk.data.override.setBy)}
                      {risk.data.override.previousLevel
                        ? `; was ${risk.data.override.previousLevel}`
                        : ''}
                    </p>
                  </div>
                ) : null}
              </div>
            )}
          </Panel>

          <Panel title="Signals about this account" description="Most recently seen first.">
            {signals.status !== 'ok' ? (
              <ReadFailure result={signals} permission="security:alert:read" />
            ) : signals.data.items.length === 0 ? (
              <Empty>No signals have been recorded about this account.</Empty>
            ) : (
              <>
                <SignalList signals={signals.data.items} linkSubject={false} />
                <CursorPager
                  path={`/security/accounts/${userId}`}
                  params={{ cursor }}
                  nextCursor={signals.data.nextCursor}
                />
              </>
            )}
          </Panel>
        </div>

        <div className="min-w-0">
          <Panel
            title="Controls"
            description="Recompute needs security:alert:triage; pinning needs security:trust-level:override."
          >
            {risk.status === 'ok' ? (
              <RiskControls target={riskView(risk.data)} />
            ) : (
              <Empty>Controls appear once the score can be read.</Empty>
            )}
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
