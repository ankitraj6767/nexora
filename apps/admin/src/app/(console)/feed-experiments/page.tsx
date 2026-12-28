import type { Metadata } from 'next';
import Link from 'next/link';
import { exactCount, humanise, relativeTime, timestamp } from '@/lib/format';
import { checkedExperimentFilter, readExperiment } from './experiment-read';
import type { FeedExperimentDay, FeedGuardrailState, RankingVariant } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure, Stat } from '../Panel';

export const metadata: Metadata = { title: 'Feed experiments' };

/** Page sizes offered. The server accepts 1..90 and defaults to 14. */
const DAY_OPTIONS = ['7', '14', '30', '90'] as const;
const DEFAULT_DAYS = '14';
const VARIANTS: RankingVariant[] = ['CONTROL', 'TREATMENT'];

/**
 * The personalised-ranking experiment: per-variant daily counts and the guardrail that can switch it off.
 *
 * <h2>One read</h2>
 * `GET /admin/feed/experiments` (`flags:read`, the same permission as the flag list, because this is the
 * evidence behind one flag's state). Paged by day with a keyset cursor: `before` is a UTC date, exclusive,
 * and `nextCursor` is what to pass for older days. Two rows per day, one per variant; a day a variant served
 * nothing simply has no row, rendered as a dash rather than as zero.
 *
 * <h2>Read-only on purpose</h2>
 * The only write the experiment has is the guardrail's automated disable. Turning the flag back on is an
 * ordinary rollout change on the flags screen, which is where this links rather than offering a second
 * control for the same thing.
 *
 * <h2>Per-day rates are not the guardrail's rate</h2>
 * The guardrail evaluates over its whole window (`windowDays`) and only once both variants reach
 * `minImpressions`. A single day's treatment rate above control is context, not a trip, and the page says so.
 */
export default async function FeedExperimentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const filter = checkedExperimentFilter(raw);
  if (!filter)
    return (
      <>
        <h1 className="mb-16 text-xl">Feed experiments</h1>
        <Panel title="Personalised ranking">
          <p role="alert" className="p-16 text-sm">
            Choose a valid UTC date and 1–90 days.
          </p>
          <Link href="/feed-experiments" className="nx-btn-secondary m-16">
            Back to first page
          </Link>
        </Panel>
      </>
    );
  const days = String(filter.days);
  const before = filter.before;
  const overview = await readExperiment(filter);

  if (overview.status !== 'ok') {
    return (
      <>
        <h1 className="mb-16 text-xl">Feed experiments</h1>
        <Panel title="Personalised ranking">
          <ReadFailure result={overview} permission="flags:read" />
          {before ? (
            <Link href="/feed-experiments" className="nx-btn-secondary m-16">
              Back to first page
            </Link>
          ) : null}
        </Panel>
      </>
    );
  }

  const data = overview.data;
  const flagHref = `/flags#flag-${encodeURIComponent(data.flagKey)}`;

  return (
    <>
      <h1 className="mb-16 text-xl">Feed experiments</h1>
      <Panel
        title="Personalised ranking"
        description="CONTROL is the shipped ranking weights; TREATMENT boosts relationship and interest."
        action={
          <Link href={flagHref} className="nx-btn-secondary">
            Open flag <code className="ml-4">{data.flagKey}</code>
          </Link>
        }
      >
        <div className="grid gap-12 p-16 sm:grid-cols-3">
          <Stat
            label="Experiment"
            value={data.experimentEnabled ? 'Enabled' : 'Disabled'}
            hint="nexora.feed.personalisation.enabled"
          />
          <Stat
            label="Flag"
            value={data.flagEnabled ? 'On' : 'Off'}
            hint={`${data.flagKey} · the flag's master switch now`}
          />
          <Stat
            label="Rollout"
            value={`${data.rolloutPercent}%`}
            hint="Configured treatment rollout, not a measured audience share"
          />
        </div>
      </Panel>

      <Panel
        title="Guardrail"
        description={`Trips when TREATMENT's negative-feedback rate over ${data.guardrailConfig.windowDays} day(s) exceeds CONTROL's by more than ${percent(data.guardrailConfig.maxRelativeIncrease, 0)}.`}
      >
        <GuardrailSummary state={data.guardrail} flagEnabled={data.flagEnabled} />
        <dl className="grid gap-8 border-t border-border p-16 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Fact
            label="Guardrail enabled"
            value={data.guardrailConfig.enabled ? 'yes' : 'no — never trips'}
          />
          <Fact label="Window" value={`${data.guardrailConfig.windowDays} day(s)`} />
          <Fact
            label="Minimum impressions per variant"
            value={exactCount(data.guardrailConfig.minImpressions)}
          />
          <Fact
            label="Maximum relative increase"
            value={`+${percent(data.guardrailConfig.maxRelativeIncrease, 0)}`}
          />
          <Fact
            label="Minimum treatment negative events"
            value={exactCount(data.guardrailConfig.minNegativeEvents)}
          />
        </dl>
      </Panel>

      <Panel
        title="Daily aggregates"
        description="Newest day first, UTC. Negative is hide post + hide author + not interested. Counts only — no user or post ids exist in these tables."
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <div>
              <label htmlFor="days" className="nx-label">
                Days per page
              </label>
              <select id="days" name="days" className="nx-input" defaultValue={days}>
                {(DAY_OPTIONS as readonly string[]).includes(days) ? null : (
                  <option value={days}>{days}</option>
                )}
                {DAY_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {value}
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
        <DailyTables days={data.days} />
        <CursorPager
          path="/feed-experiments"
          params={{ days: days === DEFAULT_DAYS ? undefined : days, before }}
          nextCursor={data.nextCursor}
          cursorParam="before"
        />
      </Panel>
    </>
  );
}

function GuardrailSummary({
  state,
  flagEnabled,
}: {
  state: FeedGuardrailState | null;
  flagEnabled: boolean;
}) {
  if (state === null) {
    return (
      <Empty hint="The guardrail row is created on its first evaluation.">
        The guardrail has not evaluated yet.
      </Empty>
    );
  }
  const tripped = state.state === 'TRIPPED';
  const idle = state.lastOutcome === 'FLAG_OFF' || state.lastOutcome === 'FLAG_MISSING';
  return (
    <div className="space-y-12 p-16">
      <div className="flex flex-wrap items-center gap-8">
        <span className={tripped ? 'nx-pill-danger' : 'nx-pill-success'}>{state.state}</span>
        {state.lastOutcome ? (
          <span className={outcomePill(state.lastOutcome)}>
            last outcome: {humanise(state.lastOutcome)}
          </span>
        ) : null}
        {state.lastEvaluatedAt ? (
          <span className="text-xs text-text-muted" title={timestamp(state.lastEvaluatedAt)}>
            evaluated {relativeTime(state.lastEvaluatedAt)}
          </span>
        ) : null}
      </div>
      {state.detail ? (
        <p className="rounded-md border border-border bg-surface-sunken p-12 text-xs text-text-muted">
          {state.detail}
        </p>
      ) : null}
      {idle ? (
        <p className="text-xs text-text-subtle">
          Flag off or absent at the last evaluation. Any comparison below is retained from an
          earlier evaluation.
        </p>
      ) : null}
      <dl className="grid gap-8 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <Fact label="Tripped at" value={state.trippedAt ? timestamp(state.trippedAt) : '—'} />
        <Fact label="Armed from" value={state.armedFrom ?? '—'} />
        <Fact
          label="Last evaluated"
          value={state.lastEvaluatedAt ? timestamp(state.lastEvaluatedAt) : '—'}
        />
        <Fact
          label="Control, window"
          value={`${guardrailRate(state.controlRate, state.controlImpressions)} (${exactCount(state.controlNegative)} / ${exactCount(state.controlImpressions)})`}
        />
        <Fact
          label="Treatment, window"
          value={`${guardrailRate(state.treatmentRate, state.treatmentImpressions)} (${exactCount(state.treatmentNegative)} / ${exactCount(state.treatmentImpressions)})`}
        />
      </dl>
      {tripped ? (
        <p className="text-xs text-text-subtle">
          The recorded trip turned the flag off.{' '}
          {flagEnabled
            ? 'The current flag is on; the next evaluation may re-arm the guardrail.'
            : 'The current flag is off.'}{' '}
          Review the{' '}
          <Link
            href={`/flags#flag-${encodeURIComponent(state.flagKey)}`}
            className="nx-focusable rounded-sm text-accent-text underline"
          >
            flags screen
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}

/** The rows compared, in order. `rate` marks the guardrail's measure so it reads first. */
const ROWS: { label: string; value: (row: FeedExperimentDay) => string }[] = [
  { label: 'Negative per impression', value: (row) => rate(row.negativePerImpression) },
  { label: 'Impressions', value: (row) => exactCount(row.impressions) },
  { label: 'Negative', value: (row) => exactCount(row.negative) },
  { label: 'Hide post', value: (row) => exactCount(row.hidePost) },
  { label: 'Hide author', value: (row) => exactCount(row.hideAuthor) },
  { label: 'Not interested', value: (row) => exactCount(row.notInterested) },
  { label: 'Pages served', value: (row) => exactCount(row.pagesServed) },
  { label: 'Items served', value: (row) => exactCount(row.itemsServed) },
];

function DailyTables({ days }: { days: FeedExperimentDay[] }) {
  const byDay = new Map<string, Partial<Record<RankingVariant, FeedExperimentDay>>>();
  for (const row of days) {
    const entry = byDay.get(row.day) ?? {};
    entry[row.variant] = row;
    byDay.set(row.day, entry);
  }
  if (byDay.size === 0) {
    return (
      <Empty hint="Rows are written as feed pages are served under the experiment. An empty window is not zero traffic if the experiment is disabled.">
        No days recorded in this window.
      </Empty>
    );
  }
  return (
    <div className="grid gap-16 p-16 lg:grid-cols-2">
      {[...byDay.entries()]
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([day, variants]) => {
          const control = variants.CONTROL?.negativePerImpression;
          const treatment = variants.TREATMENT?.negativePerImpression;
          const relative =
            control !== undefined &&
            control !== null &&
            control > 0 &&
            typeof treatment === 'number'
              ? treatment / control - 1
              : null;
          return (
            <div key={day} className="overflow-x-auto rounded-md border border-border">
              <table className="nx-table">
                <caption className="px-12 py-8 text-left text-sm font-semibold text-text">
                  {day}
                  {relative !== null ? (
                    <span
                      className="ml-8 text-xs font-normal text-text-muted"
                      title="This day alone. The guardrail evaluates over its whole window."
                    >
                      treatment {relative >= 0 ? '+' : ''}
                      {percent(relative, 1)} vs control
                    </span>
                  ) : null}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Measure</th>
                    {VARIANTS.map((variant) => (
                      <th key={variant} scope="col">
                        {variant}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((measure) => (
                    <tr key={measure.label}>
                      <th scope="row" className="font-medium">
                        {measure.label}
                      </th>
                      {VARIANTS.map((variant) => {
                        const row = variants[variant];
                        return (
                          <td key={variant} className="nx-num">
                            {row ? measure.value(row) : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</dt>
      <dd className="nx-num mt-2 text-text">{value}</dd>
    </div>
  );
}

function outcomePill(outcome: string): string {
  switch (outcome) {
    case 'REGRESSION':
      return 'nx-pill-danger';
    case 'WITHIN_THRESHOLD':
      return 'nx-pill-success';
    case 'INSUFFICIENT_DATA':
    case 'FLAG_OFF':
    case 'FLAG_MISSING':
      return 'nx-pill-warning';
    default:
      return 'nx-pill-neutral';
  }
}

/** A negative-feedback rate. Null means no impressions, which is not a zero rate. */
function rate(value: number | null | undefined): string {
  return typeof value === 'number' ? percent(value, 3) : 'no impressions';
}

function guardrailRate(value: number | null, impressions: number): string {
  return value === null
    ? 'no comparison recorded'
    : impressions === 0
      ? 'no impressions'
      : rate(value);
}

function percent(value: number, digits: number): string {
  return new Intl.NumberFormat('en', {
    style: 'percent',
    maximumFractionDigits: digits,
  }).format(value);
}
