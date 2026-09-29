'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { INCIDENT_SUMMARY_MAX, INCIDENT_TITLE_MAX } from '@/lib/limits';
import type { Incident, IncidentSeverity, IncidentStatus } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { openIncident, updateIncident, type IncidentInput } from './actions';
import { SEVERITIES, STATUSES } from './display';

/** An ISO instant as a `datetime-local` value in the browser's zone. */
function toLocalInput(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A `datetime-local` value as an ISO instant, converted here because only the browser knows its zone. */
function toInstant(local: string): string {
  if (!local) {
    return '';
  }
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/**
 * Opens an incident, or edits one.
 *
 * <h2>Status moves the timestamps, not the operator</h2>
 * Choosing Mitigated or Resolved stamps that time on the server; re-opening a resolved incident clears its
 * resolution. The form offers the status and says what each means, rather than asking for three timestamps
 * that must agree with it.
 *
 * <h2>The summary is staff-only free text</h2>
 * It is never shown outside the console, and the hint says not to paste personal data into it — an incident
 * record is about the platform, and is readable by every staff role.
 */
export function IncidentForm({ existing }: { existing?: Incident }) {
  const id = useId();
  const router = useRouter();
  const [title, setTitle] = useState(existing?.title ?? '');
  const [severity, setSeverity] = useState<IncidentSeverity>(existing?.severity ?? 'SEV3');
  const [status, setStatus] = useState<IncidentStatus>(existing?.status ?? 'OPEN');
  const [startedAt, setStartedAt] = useState(toLocalInput(existing?.startedAt));
  const [summary, setSummary] = useState(existing?.summary ?? '');
  const [runbookId, setRunbookId] = useState(existing?.runbookId ?? '');
  const [result, setResult] = useState<ActionResult | null>(null);

  const fieldError = (field: string) => result?.fieldErrors?.[field];
  const describe = (field: string, hintId?: string) =>
    [fieldError(field) ? `${id}-${field}-error` : null, hintId ?? null].filter(Boolean).join(' ') ||
    undefined;
  const errorFor = (field: string) =>
    fieldError(field) ? (
      <p id={`${id}-${field}-error`} className="mt-4 text-xs text-danger">
        {fieldError(field)}
      </p>
    ) : null;
  const input = (): IncidentInput => ({
    title,
    severity,
    ...(existing ? { status } : {}),
    startedAt: toInstant(startedAt),
    summary,
    runbookId,
  });
  const ready = title.trim().length > 0;
  const statusLabel = STATUSES.find((option) => option.value === status)?.label ?? status;

  return (
    <div className="space-y-16 p-16">
      <Feedback result={result} />
      <div>
        <label htmlFor={`${id}-title`} className="nx-label">
          Title
        </label>
        <input
          id={`${id}-title`}
          className="nx-input"
          maxLength={INCIDENT_TITLE_MAX}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-invalid={Boolean(fieldError('title'))}
          aria-describedby={describe('title')}
          placeholder="What is broken, for whom"
          required
        />
        {errorFor('title')}
      </div>
      <fieldset>
        <legend className="nx-label">Severity</legend>
        <div className="grid gap-8 sm:grid-cols-2">
          {SEVERITIES.map((option) => (
            <label key={option.value} className="flex min-h-tap items-start gap-8 text-sm">
              <input
                type="radio"
                name={`${id}-severity`}
                className="nx-focusable mt-4"
                value={option.value}
                checked={severity === option.value}
                onChange={() => setSeverity(option.value)}
              />
              <span>
                <span className="font-medium text-text">{option.label}</span>
                <span className="block text-xs text-text-muted">{option.note}</span>
              </span>
            </label>
          ))}
        </div>
        {errorFor('severity')}
      </fieldset>
      {existing ? (
        <fieldset>
          <legend className="nx-label">Status</legend>
          <div className="grid gap-8 sm:grid-cols-3">
            {STATUSES.map((option) => (
              <label key={option.value} className="flex min-h-tap items-start gap-8 text-sm">
                <input
                  type="radio"
                  name={`${id}-status`}
                  className="nx-focusable mt-4"
                  value={option.value}
                  checked={status === option.value}
                  onChange={() => setStatus(option.value)}
                />
                <span>
                  <span className="font-medium text-text">{option.label}</span>
                  <span className="block text-xs text-text-muted">{option.note}</span>
                </span>
              </label>
            ))}
          </div>
          {errorFor('status')}
        </fieldset>
      ) : null}
      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-started`} className="nx-label">
            Started
          </label>
          <input
            id={`${id}-started`}
            type="datetime-local"
            className="nx-input"
            value={startedAt}
            onChange={(event) => setStartedAt(event.target.value)}
            aria-invalid={Boolean(fieldError('startedAt'))}
            aria-describedby={describe('startedAt', `${id}-started-hint`)}
          />
          <p id={`${id}-started-hint`} className="mt-4 text-xs text-text-subtle">
            Your local time; when impact began, which is often before it was declared.{' '}
            {existing ? 'Empty keeps the current start.' : 'Empty means now.'}
          </p>
          {errorFor('startedAt')}
        </div>
        <div>
          <label htmlFor={`${id}-runbook`} className="nx-label">
            Runbook
          </label>
          <input
            id={`${id}-runbook`}
            className="nx-input"
            maxLength={6}
            value={runbookId}
            onChange={(event) => setRunbookId(event.target.value)}
            placeholder="RB-01"
            aria-invalid={Boolean(fieldError('runbookId'))}
            aria-describedby={describe('runbookId', `${id}-runbook-hint`)}
          />
          <p id={`${id}-runbook-hint`} className="mt-4 text-xs text-text-subtle">
            Optional. An RB-NN id from docs/operations/RUNBOOKS.md.
          </p>
          {errorFor('runbookId')}
        </div>
      </div>
      <div>
        <label htmlFor={`${id}-summary`} className="nx-label">
          Summary
        </label>
        <textarea
          id={`${id}-summary`}
          className="nx-input"
          rows={4}
          maxLength={INCIDENT_SUMMARY_MAX}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          aria-invalid={Boolean(fieldError('summary'))}
          aria-describedby={describe('summary', `${id}-summary-hint`)}
        />
        <p id={`${id}-summary-hint`} className="mt-4 text-xs text-text-subtle">
          Staff only, readable by every staff role. Impact, cause, what was done. No personal data.{' '}
          {INCIDENT_SUMMARY_MAX - summary.length} characters left.
        </p>
        {errorFor('summary')}
      </div>
      <ConfirmButton
        label={existing ? 'Save incident' : 'Open incident'}
        tone={severity === 'SEV1' && !existing ? 'danger' : 'primary'}
        title={existing ? `Save “${title.trim()}”?` : `Open a ${severity} incident?`}
        confirmLabel={existing ? 'Save' : 'Open incident'}
        pendingLabel="Saving…"
        disabled={!ready}
        onConfirm={async () => {
          setResult(null);
          const outcome = existing
            ? await updateIncident(existing.id, input())
            : await openIncident(input());
          setResult(outcome);
          if (outcome.incident && !existing) {
            router.push(`/incidents/${outcome.incident.id}`);
          }
        }}
      >
        <p>
          <strong>{severity}</strong> · {existing ? statusLabel : 'Open'} ·{' '}
          {startedAt ? `started ${new Date(startedAt).toLocaleString()}` : 'started now'}
          {runbookId.trim() ? ` · ${runbookId.trim().toUpperCase()}` : ''}
        </p>
        {existing && existing.status !== status ? (
          <p>
            Moving from {existing.status.toLowerCase()} to {status.toLowerCase()}
            {status === 'RESOLVED'
              ? ' stamps the resolution time now.'
              : status === 'MITIGATED'
                ? existing.status === 'RESOLVED'
                  ? ' re-opens it and clears the resolution time.'
                  : ' stamps the mitigation time now.'
                : ' re-opens it and clears the mitigation and resolution times.'}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {title.trim()}
        </p>
        <p className="text-xs">Recorded on the audit trail with the state before and after.</p>
      </ConfirmButton>
    </div>
  );
}
