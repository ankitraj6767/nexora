'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { isUuid } from '@/lib/validate';
import { Feedback } from '../Confirm';
import { generateReport } from './actions';

/**
 * Generates a draft report for a completed period.
 *
 * <h2>No confirmation, on purpose</h2>
 * Generating stores a draft that nobody outside staff can see, and generating again for the same period
 * makes another draft rather than replacing anything. The irreversible step is publishing, which is
 * confirmed on the report's own page. Friction here would teach people to click through the one that
 * matters.
 *
 * <h2>Field errors come from the server</h2>
 * The period rules are UTC calendar days, which the browser cannot evaluate in its own zone, so the
 * inputs only suggest a `max` (yesterday, UTC, computed by the server render) and the server's
 * `periodStart` / `periodEnd` messages are rendered next to the input they name.
 */
export function GenerateReportForm({
  defaultStart,
  defaultEnd,
  latestEnd,
}: {
  defaultStart: string;
  defaultEnd: string;
  /** Yesterday in UTC: the last day a report can cover. */
  latestEnd: string;
}) {
  const id = useId();
  const mounted = useRef(false);
  const inFlightOrUnconfirmed = useRef(false);
  const [blocked, setBlocked] = useState(false);
  const [periodStart, setPeriodStart] = useState(defaultStart);
  const [periodEnd, setPeriodEnd] = useState(defaultEnd);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fieldError = (field: string) => result?.fieldErrors?.[field];
  const describe = (field: string, hintId: string) =>
    [fieldError(field) ? `${id}-${field}-error` : null, hintId].filter(Boolean).join(' ');
  const errorFor = (field: string) =>
    fieldError(field) ? (
      <p id={`${id}-${field}-error`} className="mt-4 text-xs text-danger">
        {fieldError(field)}
      </p>
    ) : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightOrUnconfirmed.current) return;
    inFlightOrUnconfirmed.current = true;
    const originHref = window.location.href;
    setPending(true);
    setResult(null);
    try {
      const outcome = await generateReport(periodStart, periodEnd);
      setResult(outcome);
      const report = outcome.report;
      // A generated draft has its own authorized read route. Load it directly
      // instead of relying on a second App Router update after the action.
      if (
        mounted.current &&
        window.location.href === originHref &&
        outcome.success &&
        !outcome.error &&
        report?.status === 'DRAFT' &&
        report.periodStart === periodStart &&
        report.periodEnd === periodEnd &&
        isUuid(report.id)
      ) {
        setBlocked(true);
        window.location.assign(`/transparency-reports/${report.id}`);
      } else if (outcome.check || outcome.success || !outcome.error) {
        setBlocked(true);
        setResult({
          error:
            'The generated draft could not be confirmed here. Check the report list before generating another draft.',
        });
      } else {
        inFlightOrUnconfirmed.current = false;
      }
    } catch {
      setBlocked(true);
      setResult({
        error:
          'The generated draft could not be confirmed. Check the report list before generating another draft.',
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="space-y-16 p-16" onSubmit={submit} noValidate>
      <Feedback result={result} />
      {blocked ? (
        <a
          href="/transparency-reports"
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm underline"
        >
          Check reports in a new tab
        </a>
      ) : null}

      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-periodStart`} className="nx-label">
            First day
          </label>
          <input
            id={`${id}-periodStart`}
            type="date"
            className="nx-input"
            value={periodStart}
            max={latestEnd}
            onChange={(event) => setPeriodStart(event.target.value)}
            aria-invalid={Boolean(fieldError('periodStart'))}
            aria-describedby={describe('periodStart', `${id}-periodStart-hint`)}
            required
          />
          <p id={`${id}-periodStart-hint`} className="mt-4 text-xs text-text-subtle">
            Included in the report. UTC calendar day.
          </p>
          {errorFor('periodStart')}
        </div>
        <div>
          <label htmlFor={`${id}-periodEnd`} className="nx-label">
            Last day
          </label>
          <input
            id={`${id}-periodEnd`}
            type="date"
            className="nx-input"
            value={periodEnd}
            max={latestEnd}
            onChange={(event) => setPeriodEnd(event.target.value)}
            aria-invalid={Boolean(fieldError('periodEnd'))}
            aria-describedby={describe('periodEnd', `${id}-periodEnd-hint`)}
            required
          />
          <p id={`${id}-periodEnd-hint`} className="mt-4 text-xs text-text-subtle">
            Included. Must be a finished day (before today, UTC); the period covers at most 366
            days.
          </p>
          {errorFor('periodEnd')}
        </div>
      </div>

      <button
        type="submit"
        className="nx-btn-primary"
        disabled={blocked || pending || !periodStart || !periodEnd}
      >
        {pending ? 'Generating…' : 'Generate draft'}
      </button>
    </form>
  );
}
