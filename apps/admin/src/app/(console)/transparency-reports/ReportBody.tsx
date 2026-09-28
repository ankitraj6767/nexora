import type { ReactNode } from 'react';
import { humanise } from '@/lib/format';
import type { TransparencyCell, TransparencyReportBody } from '@/lib/types';
import { Panel } from '../Panel';
import { cellText, durationText, isSuppressed } from './display';

/**
 * Every section of a stored report, as the public will read it.
 *
 * <h2>Suppressed cells are shown verbatim</h2>
 * A count under the threshold is stored as `"<10"` and never as a number, so nothing here could reveal
 * it; the marker is rendered exactly as stored so the reviewer sees the same cell the public copy has.
 *
 * <h2>Nothing in the body is dropped</h2>
 * The known sections get their own tables. Any key the console does not know yet — a section added to
 * `TransparencyStatistics.Report` after this screen was written — is rendered generically under "Other
 * sections", because a reviewer approving a report for publication has to see all of what they approve.
 */

const KNOWN_KEYS = new Set([
  'periodStart',
  'periodEnd',
  'suppressionThreshold',
  'reports',
  'cases',
  'decisions',
  'appeals',
  'timeToDecision',
  'geoRestrictions',
]);

export function ReportBody({ body }: { body: TransparencyReportBody }) {
  const threshold = body.suppressionThreshold;
  // Typed as `unknown` on purpose: these are exactly the values this console has no type for.
  const entries: [string, unknown][] = Object.entries(body);
  const unknown = entries.filter(([key]) => !KNOWN_KEYS.has(key));

  return (
    <>
      <Panel
        title="Reports received"
        description="Reports filed in the period, by the reason the reporter chose."
      >
        <Figures>
          <Figure label="Total" cell={body.reports?.total} threshold={threshold} />
        </Figures>
        <Breakdown
          caption="Reports received by reason"
          heading="Reason"
          rows={body.reports?.breakdown}
          threshold={threshold}
        />
      </Panel>

      <Panel title="Cases opened" description="Moderation cases opened in the period, by source.">
        <Figures>
          <Figure label="Total" cell={body.cases?.total} threshold={threshold} />
        </Figures>
        <Breakdown
          caption="Cases opened by source"
          heading="Source"
          rows={body.cases?.breakdown}
          threshold={threshold}
        />
      </Panel>

      <Panel
        title="Decisions"
        description="Decisions taken in the period. Reversed counts those decided in the period and reversed since."
      >
        <Figures>
          <Figure label="Total" cell={body.decisions?.total} threshold={threshold} />
          <Figure label="Reversed since" cell={body.decisions?.reversed} threshold={threshold} />
        </Figures>
        <Breakdown
          caption="Decisions by action"
          heading="Action"
          rows={body.decisions?.byAction}
          threshold={threshold}
        />
        <Breakdown
          caption="Decisions by reason"
          heading="Reason"
          rows={body.decisions?.byReason}
          threshold={threshold}
        />
      </Panel>

      <Panel title="Appeals" description="Appeals filed and decided in the period.">
        <Figures>
          <Figure label="Filed" cell={body.appeals?.filed} threshold={threshold} />
          <Figure label="Decided" cell={body.appeals?.decided} threshold={threshold} />
          <Figure label="Overturned" cell={body.appeals?.overturned} threshold={threshold} />
        </Figures>
        <Breakdown
          caption="Appeals by outcome"
          heading="Outcome"
          rows={body.appeals?.byOutcome}
          threshold={threshold}
        />
      </Panel>

      <Panel title="Time to decision" description="How long the cases decided in the period took.">
        <Figures>
          <Figure
            label="Cases decided"
            cell={body.timeToDecision?.decidedCases}
            threshold={threshold}
          />
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">Median</dt>
            <dd className="nx-num mt-2 text-lg font-semibold text-text">
              {typeof body.timeToDecision?.medianSeconds === 'number'
                ? durationText(body.timeToDecision.medianSeconds)
                : 'Not published'}
            </dd>
            {typeof body.timeToDecision?.medianSeconds === 'number' ? null : (
              <dd className="mt-2 text-xs text-text-subtle">
                Too few cases were decided for a median to be published.
              </dd>
            )}
          </div>
        </Figures>
      </Panel>

      <Panel
        title="Geographic restrictions"
        description="Content withheld in a jurisdiction rather than removed everywhere."
      >
        <Figures>
          <Figure label="Total" cell={body.geoRestrictions?.total} threshold={threshold} />
          <Figure
            label="From legal notices"
            cell={body.geoRestrictions?.fromLegalNotices}
            threshold={threshold}
          />
        </Figures>
      </Panel>

      {unknown.length > 0 ? (
        <Panel
          title="Other sections"
          description="Present in the stored report but not laid out by this console yet. Shown in full so nothing is published unseen."
        >
          <dl className="space-y-12 p-16 text-sm">
            {unknown.map(([key, value]) => (
              <div key={key}>
                <dt className="font-medium text-text">{humanise(key)}</dt>
                <dd className="mt-4">
                  <GenericValue value={value} />
                </dd>
              </div>
            ))}
          </dl>
        </Panel>
      ) : null}
    </>
  );
}

function Figures({ children }: { children: ReactNode }) {
  return <dl className="flex flex-wrap gap-24 px-16 py-12">{children}</dl>;
}

function Figure({
  label,
  cell,
  threshold,
}: {
  label: string;
  cell: TransparencyCell | null | undefined;
  threshold: number;
}) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</dt>
      <dd
        className="nx-num mt-2 text-lg font-semibold text-text"
        title={isSuppressed(cell) ? `Suppressed: fewer than ${threshold}` : undefined}
      >
        {cellText(cell)}
      </dd>
    </div>
  );
}

function Breakdown({
  caption,
  heading,
  rows,
  threshold,
}: {
  caption: string;
  heading: string;
  rows: Record<string, TransparencyCell> | null | undefined;
  threshold: number;
}) {
  const entries = Object.entries(rows ?? {});
  if (entries.length === 0) {
    return (
      <p className="border-t border-border px-16 py-12 text-sm text-text-muted">
        {caption}: no categories in this report.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto border-t border-border">
      <table className="nx-table">
        <caption className="px-16 pt-12 text-left text-sm font-medium text-text">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{heading}</th>
            <th scope="col" className="text-right">
              Count
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map(([key, cell]) => (
            <tr key={key}>
              <th scope="row" className="font-normal">
                {humanise(key)}
              </th>
              <td
                className="nx-num text-right"
                title={isSuppressed(cell) ? `Suppressed: fewer than ${threshold}` : undefined}
              >
                {cellText(cell)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Any JSON value, rendered as nested definition lists. Used only for sections this console does not know. */
function GenericValue({ value }: { value: unknown }): ReactNode {
  if (typeof value === 'number' || typeof value === 'string') {
    return <span className="nx-num text-text">{cellText(value)}</span>;
  }
  if (typeof value === 'boolean') {
    return <span className="text-text">{value ? 'yes' : 'no'}</span>;
  }
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    return items.length === 0 ? (
      <span className="text-text-muted">none</span>
    ) : (
      <ul className="list-disc space-y-2 pl-16">
        {items.map((item, index) => (
          <li key={index}>
            <GenericValue value={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    return entries.length === 0 ? (
      <span className="text-text-muted">none</span>
    ) : (
      <dl className="grid grid-cols-[auto_1fr] gap-x-16 gap-y-4">
        {entries.map(([key, inner]) => (
          <div key={key} className="contents">
            <dt className="text-text-muted">{humanise(key)}</dt>
            <dd>
              <GenericValue value={inner} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span className="text-text-muted">—</span>;
}
