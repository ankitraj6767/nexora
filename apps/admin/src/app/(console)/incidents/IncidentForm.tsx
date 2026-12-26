'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { INCIDENT_SUMMARY_MAX, INCIDENT_TITLE_MAX } from '@/lib/limits';
import type { Incident, IncidentSeverity, IncidentStatus } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { openIncident, reloadIncident, updateIncident, type IncidentInput } from './actions';
import { isUuid } from '@/lib/validate';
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
  return Number.isNaN(date.getTime()) ? local : date.toISOString();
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
  const [startEdited, setStartEdited] = useState(false);
  const [summary, setSummary] = useState(existing?.summary ?? '');
  const [runbookId, setRunbookId] = useState(existing?.runbookId ?? '');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [reviewed, setReviewed] = useState<{
    source: Incident | undefined;
    incident: Incident;
  } | null>(null);
  const current = reviewed?.source === existing ? (reviewed?.incident ?? existing) : existing;
  const [blocked, setBlocked] = useState(false),
    [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ActionResult | null>(null);
  const inFlight = useRef(false),
    locked = useRef(false);
  const readCurrent = async (target: Incident, afterConfirmed = false) => {
    try {
      const response = await reloadIncident(target);
      if (!response.incident) {
        setReview({ error: response.error ?? 'The current incident could not be read.' });
        return;
      }
      const fresh = response.incident;
      setReviewed({ source: existing, incident: fresh });
      if (afterConfirmed || !startEdited) setStartedAt(toLocalInput(fresh.startedAt));
      if (afterConfirmed) setStartEdited(false);
      setReview(
        afterConfirmed
          ? null
          : {
              success:
                'Current incident read. Compare the stored incident and your retained draft before deciding.',
            },
      );
      locked.current = false;
      setBlocked(false);
      router.refresh();
    } catch {
      setReview({ error: 'The current incident could not be read. Try the read again.' });
    }
  };
  const refresh = async () => {
    if (!current || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    try {
      await readCurrent(current);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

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
    startedAt: existing && !startEdited ? '' : toInstant(startedAt),
    summary,
    runbookId,
  });
  const ready = title.trim().length > 0;
  const statusLabel = STATUSES.find((option) => option.value === status)?.label ?? status;

  return (
    <div className="space-y-16 p-16">
      <Feedback result={result} />
      {review ? <Feedback result={review} /> : null}
      {blocked ? (
        existing ? (
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={busy}
            onClick={() => void refresh()}
          >
            Read current incident
          </button>
        ) : (
          <a
            href="/incidents"
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm underline"
          >
            Check current incidents in a new tab
          </a>
        )
      ) : null}
      {review?.success && current ? (
        <section
          aria-label="Current stored incident"
          className="rounded-md border border-border p-12 text-xs text-text-muted"
        >
          <p>
            {current.title} · {current.severity} · {current.status}
          </p>
          <p>
            Started {new Date(current.startedAt).toLocaleString()} ·{' '}
            {current.runbookId ?? 'No runbook'}
          </p>
          <p className="whitespace-pre-wrap">{current.summary ?? 'No summary'}</p>
        </section>
      ) : null}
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
            onChange={(event) => {
              setStartedAt(event.target.value);
              setStartEdited(true);
            }}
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
        disabled={!ready || blocked || busy}
        onConfirm={async () => {
          if (inFlight.current || locked.current) return;
          inFlight.current = true;
          setBusy(true);
          setResult(null);
          setReview(null);
          try {
            const outcome = current
              ? await updateIncident(current, input())
              : await openIncident(input());
            setResult(outcome);
            if (outcome.check) {
              locked.current = true;
              setBlocked(true);
            }
            if (outcome.success && outcome.incident && isUuid(outcome.incident.id)) {
              if (!existing) {
                locked.current = true;
                setBlocked(true);
                window.location.assign(`/incidents/${outcome.incident.id}`);
              } else {
                // The write response can precede storage timestamp precision normalization. Read the exact
                // persisted record before permitting another edit, not an optimistic second write.
                setReviewed({ source: existing, incident: outcome.incident });
                locked.current = true;
                setBlocked(true);
                await readCurrent(outcome.incident, true);
              }
            } else if (outcome.success) {
              locked.current = true;
              setBlocked(true);
              setResult({
                error:
                  'The incident change could not be confirmed. Read the current incident before another decision.',
              });
            }
          } catch {
            locked.current = true;
            setBlocked(true);
            setResult({
              error:
                'The incident change could not be confirmed. Read the current incident before another decision.',
            });
          } finally {
            inFlight.current = false;
            setBusy(false);
          }
        }}
      >
        <p>
          <strong>{severity}</strong> · {existing ? statusLabel : 'Open'} ·{' '}
          {existing && (!startEdited || !startedAt)
            ? `started ${new Date(current?.startedAt ?? existing.startedAt).toLocaleString()}`
            : startedAt
              ? `started ${new Date(startedAt).toLocaleString()}`
              : 'started now'}
          {runbookId.trim() ? ` · ${runbookId.trim().toUpperCase()}` : ''}
        </p>
        {current && current.status !== status ? (
          <p>
            Moving from {current.status.toLowerCase()} to {status.toLowerCase()}
            {status === 'RESOLVED'
              ? ' stamps the resolution time now.'
              : status === 'MITIGATED'
                ? current.status === 'RESOLVED'
                  ? ' re-opens it and clears the resolution time.'
                  : ' stamps the mitigation time now.'
                : ' re-opens it and clears the mitigation and resolution times.'}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {title.trim()}
        </p>
        <p className="text-xs">
          Changes are recorded on the audit trail with the state before and after.
        </p>
      </ConfirmButton>
    </div>
  );
}
