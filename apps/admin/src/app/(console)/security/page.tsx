import type { Metadata } from 'next';
import Link from 'next/link';
import { exactCount, humanise, relativeTime, shortId, timestamp } from '@/lib/format';
import { param, queryOf } from '@/lib/read';
import { Empty, Panel, ReadFailure } from '../Panel';
import { SignalList } from './SignalList';
import {
  readSecuritySummary,
  readSecuritySignals,
  REVIEW_SIGNAL_TYPES,
  REVIEW_WINDOWS,
} from './security-review-read';

export const metadata: Metadata = { title: 'Security review' };

const GROUP_LABELS: Record<string, string> = {
  SUSPICIOUS_LOGINS: 'Suspicious logins',
  SUSPECTED_BOTS: 'Suspected bots',
  ATO_SEQUENCES: 'Account-takeover sequences',
  RATE_LIMIT_VIOLATIONS: 'Rate-limit violations',
};

/**
 * Security review: the four summary tiles and the signal list.
 *
 * `security:alert:read` to look (SENIOR_MODERATOR, TRUST_SAFETY_ADMIN, OPERATIONS_ADMIN, ADMIN);
 * `security:alert:triage` to acknowledge or dismiss. A `MODERATOR` holds neither, and sees the named
 * refusal.
 *
 * Each group's most-signalled accounts link to that account's risk review, which is where the score, its
 * factors and any trust override live.
 */
export default async function SecurityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const window = param(raw.window) ?? 'P7D';
  const type = param(raw.type);
  const status = param(raw.status) ?? 'OPEN';
  const subjectUserId = param(raw.subjectUserId);
  const minScore = param(raw.minScore);
  const cursor = param(raw.cursor);
  const filters = { type, status, subjectUserId, minScore };
  const [summary, signals] = await Promise.all([
    readSecuritySummary(window),
    readSecuritySignals(filters, cursor),
  ]);

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">Security review</h1>
        <Link href="/security/links" className="nx-btn-secondary ml-auto">
          Link reputation
        </Link>
      </div>

      <Panel
        title="Summary"
        description={
          summary.status === 'ok'
            ? `Since ${timestamp(summary.data.windowStart)}. Generated ${relativeTime(summary.data.generatedAt)}. Window applies to signals last seen since then; occurrence counts are accumulated on those rows, not events within the window.`
            : undefined
        }
        action={
          <form method="GET" className="flex items-end gap-8">
            {Object.entries({ ...filters, cursor }).map(([name, value]) =>
              value !== undefined ? (
                <input key={name} type="hidden" name={name} value={value} />
              ) : null,
            )}
            <div>
              <label htmlFor="window" className="nx-label">
                Window
              </label>
              <select id="window" name="window" className="nx-input" defaultValue={window}>
                {!REVIEW_WINDOWS.some((option) => option.value === window) ? (
                  <option value={window} disabled>
                    Invalid window
                  </option>
                ) : null}
                {REVIEW_WINDOWS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="nx-btn-secondary">
              Apply
            </button>
          </form>
        }
      >
        {summary.status !== 'ok' ? (
          <ReadFailure result={summary} permission="security:alert:read" />
        ) : (
          <div className="grid gap-12 p-16 md:grid-cols-2 xl:grid-cols-4">
            {summary.data.groups.map((group) => (
              <section
                key={group.group}
                className="nx-card p-16"
                aria-label={GROUP_LABELS[group.group] ?? group.group}
              >
                <h3 className="text-xs font-medium uppercase tracking-wide text-text-muted">
                  {GROUP_LABELS[group.group] ?? humanise(group.group)}
                </h3>
                <p className="nx-num mt-4 text-2xl font-semibold text-text">
                  {exactCount(group.open)}
                  <span className="ml-8 text-sm font-normal text-text-muted">open</span>
                </p>
                <p className="mt-4 text-xs text-text-subtle">
                  {exactCount(group.signals)} signal(s), {exactCount(group.occurrences)}{' '}
                  occurrence(s)
                  {group.lastSeenAt ? ` · last ${relativeTime(group.lastSeenAt)}` : ''}
                </p>
                {group.byType.length > 0 ? (
                  <ul className="mt-8 space-y-2 text-xs text-text-muted">
                    {group.byType.map((row) => (
                      <li key={row.type}>
                        <Link
                          href={`/security${queryOf({ window, type: row.type, status: 'ALL' })}`}
                          prefetch={false}
                          title="Filter the signal list by type across all dates"
                          className="nx-focusable rounded-sm underline"
                        >
                          {humanise(row.type)}
                        </Link>
                        : {exactCount(row.signals)} across {exactCount(row.accounts)} account(s)
                      </li>
                    ))}
                  </ul>
                ) : null}
                {group.topAccounts.length > 0 ? (
                  <>
                    <h4 className="mt-12 text-xs font-semibold text-text">
                      Most recorded occurrences
                    </h4>
                    <ul className="mt-4 space-y-2 text-xs">
                      {group.topAccounts.map((account) => (
                        <li key={account.userId}>
                          <Link
                            href={`/security/accounts/${account.userId}`}
                            prefetch={false}
                            className="nx-focusable rounded-sm text-accent-text underline"
                            title={account.userId}
                          >
                            {shortId(account.userId)}
                          </Link>{' '}
                          <span className="text-text-muted">
                            {exactCount(account.occurrences)} occurrence(s) across{' '}
                            {exactCount(account.signals)} signal(s)
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </section>
            ))}
          </div>
        )}
      </Panel>

      <Panel
        title="Signals"
        description="Most recently seen first. The summary window does not filter this list."
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <input type="hidden" name="window" value={window} />
            <div>
              <label htmlFor="type" className="nx-label">
                Type
              </label>
              <select id="type" name="type" className="nx-input" defaultValue={type ?? ''}>
                <option value="">Any</option>
                {type && !(REVIEW_SIGNAL_TYPES as readonly string[]).includes(type) ? (
                  <option value={type} disabled>
                    Invalid type
                  </option>
                ) : null}
                {REVIEW_SIGNAL_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {humanise(value)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="status" className="nx-label">
                Status
              </label>
              <select id="status" name="status" className="nx-input" defaultValue={status}>
                {!['OPEN', 'ACKNOWLEDGED', 'DISMISSED', 'ALL'].includes(status) ? (
                  <option value={status} disabled>
                    Invalid status
                  </option>
                ) : null}
                <option value="OPEN">Open</option>
                <option value="ACKNOWLEDGED">Acknowledged</option>
                <option value="DISMISSED">Dismissed</option>
                <option value="ALL">All</option>
              </select>
            </div>
            <div>
              <label htmlFor="subjectUserId" className="nx-label">
                Account id
              </label>
              <input
                id="subjectUserId"
                name="subjectUserId"
                className="nx-input"
                defaultValue={subjectUserId ?? ''}
                placeholder="any"
              />
            </div>
            <div>
              <label htmlFor="minScore" className="nx-label">
                Minimum score
              </label>
              <input
                id="minScore"
                name="minScore"
                type="number"
                step="0.1"
                min="0"
                className="nx-input w-96"
                defaultValue={minScore ?? ''}
              />
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {signals.status !== 'ok' ? (
          <ReadFailure result={signals} permission="security:alert:read" />
        ) : signals.data.items.length === 0 ? (
          <Empty hint="Detectors write signals as they fire. Widen the status or clear the filters.">
            No signals available on this page.
          </Empty>
        ) : (
          <>
            <SignalList signals={signals.data.items} />
          </>
        )}
        {signals.status !== 'forbidden' ? (
          <SignalPager
            filters={{ window, ...filters }}
            cursor={cursor}
            next={signals.status === 'ok' ? signals.data.nextCursor : null}
          />
        ) : null}
      </Panel>
    </>
  );
}
function SignalPager({
  filters,
  cursor,
  next,
}: {
  filters: Record<string, string | undefined>;
  cursor?: string;
  next: string | null;
}) {
  if (!cursor && !next) return null;
  const fields = Object.entries(filters)
    .filter(([, v]) => v !== undefined)
    .map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);
  return (
    <nav
      aria-label="Signal pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <form action="/security" method="get">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {next ? (
        <form action="/security" method="get" className="ml-auto">
          {fields}
          <input type="hidden" name="cursor" value={next} />
          <button type="submit" className="nx-btn-secondary">
            Next page
          </button>
        </form>
      ) : null}
    </nav>
  );
}
