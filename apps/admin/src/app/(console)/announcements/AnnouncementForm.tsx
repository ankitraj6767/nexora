'use client';

import { useId, useRef, useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { ANNOUNCEMENT_BODY_MAX, ANNOUNCEMENT_TITLE_MAX } from '@/lib/limits';
import type { Announcement, AnnouncementSeverity } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { ConfirmButton, Feedback } from '../Confirm';
import {
  createAnnouncement,
  readAnnouncement,
  updateAnnouncement,
  type AnnouncementInput,
  type AnnouncementActionResult,
} from './actions';

const PLATFORMS = [
  { value: 'web', label: 'Web' },
  { value: 'android', label: 'Android' },
  { value: 'ios', label: 'iOS' },
  { value: 'admin', label: 'Admin console' },
] as const;

const SEVERITIES: { value: AnnouncementSeverity; label: string; note: string }[] = [
  { value: 'INFO', label: 'Info', note: 'A notice. Dismissible by default.' },
  { value: 'WARNING', label: 'Warning', note: 'Degraded service or a change people must act on.' },
  {
    value: 'CRITICAL',
    label: 'Critical',
    note: 'An outage. Never dismissible — the server refuses a dismissible critical notice.',
  },
];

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

function splitList(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Creates or edits an announcement.
 *
 * <h2>The confirmation states the reach</h2>
 * An announcement is shown to every signed-in and signed-out viewer it targets, on every platform it
 * names. The failure mode is publishing a CRITICAL banner to everybody when it was meant for Android in
 * one country, so the dialogue restates severity, platforms, countries and locales and the window before
 * anything is sent.
 *
 * <h2>Server field errors land next to their field</h2>
 * `describeFailure` returns the server's per-field messages keyed by field name, and each input is
 * `aria-describedby` its message, so a screen reader hears "The end has to be after the start." on the end
 * input rather than a generic failure at the top.
 */
export function AnnouncementForm({
  existing,
  onCurrent,
  onUnconfirmed,
}: {
  existing?: Announcement;
  onCurrent?: (snapshot: Announcement) => void;
  onUnconfirmed?: () => void;
}) {
  const id = useId();
  const [local, setLocal] = useState({ source: existing, snapshot: existing });
  const current = local.source === existing ? local.snapshot : existing;
  const setCurrent = (snapshot: Announcement) => setLocal({ source: existing, snapshot });
  const [title, setTitle] = useState(existing?.title ?? '');
  const [body, setBody] = useState(existing?.body ?? '');
  const [severity, setSeverity] = useState<AnnouncementSeverity>(existing?.severity ?? 'INFO');
  const [platforms, setPlatforms] = useState<string[]>(existing?.target.platforms ?? []);
  const [countries, setCountries] = useState((existing?.target.countries ?? []).join(', '));
  const [locales, setLocales] = useState((existing?.target.locales ?? []).join(', '));
  const [startsAt, setStartsAt] = useState(toLocalInput(existing?.startsAt));
  const [endsAt, setEndsAt] = useState(toLocalInput(existing?.endsAt));
  const [startEdited, setStartEdited] = useState(false);
  const [endEdited, setEndEdited] = useState(false);
  const [dismissible, setDismissible] = useState(existing?.dismissible ?? true);
  const [result, setResult] = useState<ActionResult | null>(null);
  const createInFlightOrSettled = useRef(false);
  const editInFlight = useRef(false);
  const editLocked = useRef(false);
  const [editBlocked, setEditBlocked] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [reviewedCurrent, setReviewedCurrent] = useState(false);
  const readCurrent = async () => {
    if (!current || editInFlight.current) return;
    editInFlight.current = true;
    setEditBusy(true);
    try {
      const response = await readAnnouncement(current);
      if (!response.announcement) {
        setResult({ error: response.error ?? 'The current announcement could not be read.' });
        return;
      }
      const fresh = response.announcement;
      setCurrent(fresh);
      onCurrent?.(fresh);
      setReviewedCurrent(true);
      if (!startEdited) setStartsAt(toLocalInput(fresh.startsAt));
      if (!endEdited) setEndsAt(toLocalInput(fresh.endsAt));
      if (fresh.status === 'WITHDRAWN') {
        setResult({ error: 'This announcement is withdrawn and cannot be edited.' });
        return;
      }
      setResult({
        success: 'Current announcement read. Review the retained draft before deciding.',
      });
      editLocked.current = false;
      setEditBlocked(false);
    } catch {
      setResult({ error: 'The current announcement could not be read. Try the read again.' });
    } finally {
      editInFlight.current = false;
      setEditBusy(false);
    }
  };
  const [createReceipt, setCreateReceipt] = useState<{ href: string | null } | null>(null);

  const critical = severity === 'CRITICAL';
  const ready = title.trim().length > 0 && body.trim().length > 0;
  const fieldError = (field: string) => result?.fieldErrors?.[field];

  const input = (): AnnouncementInput => ({
    title,
    body,
    severity,
    platforms,
    countries: splitList(countries),
    locales: splitList(locales),
    startsAt: existing && !startEdited ? '' : toInstant(startsAt),
    endsAt: existing && !endEdited ? undefined : toInstant(endsAt),
    dismissible: critical ? false : dismissible,
  });

  const reach = (list: string[], everyone: string) =>
    list.length === 0 ? everyone : list.join(', ');

  const describe = (field: string, hintId?: string) =>
    [fieldError(field) ? `${id}-${field}-error` : null, hintId ?? null].filter(Boolean).join(' ') ||
    undefined;

  const errorFor = (field: string) =>
    fieldError(field) ? (
      <p id={`${id}-${field}-error`} className="mt-4 text-xs text-danger">
        {fieldError(field)}
      </p>
    ) : null;

  return (
    <div className="space-y-16 p-16">
      <Feedback result={result} />
      {editBlocked ? (
        <button
          className="nx-btn-secondary"
          type="button"
          disabled={editBusy}
          onClick={() => void readCurrent()}
        >
          Read current announcement
        </button>
      ) : null}
      {reviewedCurrent && current ? (
        <section
          className="rounded-md border border-border p-12 text-xs text-text-muted"
          aria-label="Current stored announcement"
        >
          <p>
            Current: {current.title} · {current.severity} · {current.status}
          </p>
          <p className="whitespace-pre-wrap">{current.body}</p>
          <p>
            {reach(current.target.platforms, 'every platform')} ·{' '}
            {reach(current.target.countries, 'every country')} ·{' '}
            {reach(current.target.locales, 'every language')}
          </p>
          <p>
            Starts {new Date(current.startsAt).toLocaleString()} ·{' '}
            {current.endsAt
              ? `ends ${new Date(current.endsAt).toLocaleString()}`
              : 'until withdrawn'}{' '}
            · {current.dismissible ? 'dismissible' : 'not dismissible'}
          </p>
        </section>
      ) : null}
      {createReceipt ? (
        <a
          className="text-sm underline"
          href={createReceipt.href ?? '/announcements'}
          target={createReceipt.href ? undefined : '_blank'}
          rel={createReceipt.href ? undefined : 'noopener noreferrer'}
        >
          {createReceipt.href ? 'Open saved announcement' : 'Check announcements in a new tab'}
        </a>
      ) : null}

      <div>
        <label htmlFor={`${id}-title`} className="nx-label">
          Title
        </label>
        <input
          id={`${id}-title`}
          className="nx-input"
          maxLength={ANNOUNCEMENT_TITLE_MAX}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-invalid={Boolean(fieldError('title'))}
          aria-describedby={describe('title')}
          required
        />
        {errorFor('title')}
      </div>

      <div>
        <label htmlFor={`${id}-body`} className="nx-label">
          Body
        </label>
        <textarea
          id={`${id}-body`}
          className="nx-input"
          rows={3}
          maxLength={ANNOUNCEMENT_BODY_MAX}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          aria-invalid={Boolean(fieldError('body'))}
          aria-describedby={describe('body', `${id}-body-count`)}
          required
        />
        <p id={`${id}-body-count`} className="mt-4 text-xs text-text-subtle">
          {ANNOUNCEMENT_BODY_MAX - body.length} characters left. Plain text; no links are rendered.
        </p>
        {errorFor('body')}
      </div>

      <fieldset>
        <legend className="nx-label">Severity</legend>
        <div className="flex flex-wrap gap-16">
          {SEVERITIES.map((option) => (
            <label key={option.value} className="flex max-w-xs items-start gap-8 text-sm">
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

      <fieldset>
        <legend className="nx-label">Platforms (none checked means every platform)</legend>
        <div className="flex flex-wrap gap-16">
          {PLATFORMS.map((platform) => (
            <label key={platform.value} className="flex min-h-tap items-center gap-8 text-sm">
              <input
                type="checkbox"
                className="nx-focusable"
                checked={platforms.includes(platform.value)}
                onChange={(event) =>
                  setPlatforms((current) =>
                    event.target.checked
                      ? [...current, platform.value]
                      : current.filter((value) => value !== platform.value),
                  )
                }
              />
              {platform.label}
            </label>
          ))}
        </div>
        {errorFor('target.platforms')}
      </fieldset>

      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-countries`} className="nx-label">
            Countries
          </label>
          <input
            id={`${id}-countries`}
            className="nx-input"
            value={countries}
            onChange={(event) => setCountries(event.target.value)}
            placeholder="everywhere"
            aria-invalid={Boolean(fieldError('target.countries'))}
            aria-describedby={describe('target.countries', `${id}-countries-hint`)}
          />
          <p id={`${id}-countries-hint`} className="mt-4 text-xs text-text-subtle">
            ISO alpha-2 codes, comma-separated (IN, GB). Signed-out viewers never match a country.
          </p>
          {errorFor('target.countries')}
        </div>
        <div>
          <label htmlFor={`${id}-locales`} className="nx-label">
            Locales
          </label>
          <input
            id={`${id}-locales`}
            className="nx-input"
            value={locales}
            onChange={(event) => setLocales(event.target.value)}
            placeholder="every language"
            aria-invalid={Boolean(fieldError('target.locales'))}
            aria-describedby={describe('target.locales', `${id}-locales-hint`)}
          />
          <p id={`${id}-locales-hint`} className="mt-4 text-xs text-text-subtle">
            Tags such as hi or en-IN. &ldquo;en&rdquo; also matches en-IN.
          </p>
          {errorFor('target.locales')}
        </div>
      </div>
      {errorFor('target')}

      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-starts`} className="nx-label">
            Starts
          </label>
          <input
            id={`${id}-starts`}
            type="datetime-local"
            className="nx-input"
            value={startsAt}
            onChange={(event) => {
              setStartsAt(event.target.value);
              setStartEdited(true);
            }}
            aria-invalid={Boolean(fieldError('startsAt'))}
            aria-describedby={describe('startsAt', `${id}-starts-hint`)}
          />
          <p id={`${id}-starts-hint`} className="mt-4 text-xs text-text-subtle">
            Your local time. {existing ? 'Empty keeps the current start.' : 'Empty means now.'}
          </p>
          {errorFor('startsAt')}
        </div>
        <div>
          <label htmlFor={`${id}-ends`} className="nx-label">
            Ends
          </label>
          <input
            id={`${id}-ends`}
            type="datetime-local"
            className="nx-input"
            value={endsAt}
            onChange={(event) => {
              setEndsAt(event.target.value);
              setEndEdited(true);
            }}
            aria-invalid={Boolean(fieldError('endsAt'))}
            aria-describedby={describe('endsAt', `${id}-ends-hint`)}
          />
          <p id={`${id}-ends-hint`} className="mt-4 text-xs text-text-subtle">
            Optional, at most a year after the start. Empty runs until withdrawn.
          </p>
          {errorFor('endsAt')}
        </div>
      </div>

      <div>
        <label className="flex min-h-tap items-center gap-8 text-sm">
          <input
            type="checkbox"
            className="nx-focusable"
            checked={critical ? false : dismissible}
            disabled={critical}
            onChange={(event) => setDismissible(event.target.checked)}
            aria-describedby={critical ? `${id}-dismiss-hint` : undefined}
          />
          Viewers can dismiss it
        </label>
        {critical ? (
          <p id={`${id}-dismiss-hint`} className="text-xs text-text-subtle">
            Critical notices stay until they end or are withdrawn.
          </p>
        ) : null}
        {errorFor('dismissible')}
      </div>

      <ConfirmButton
        label={existing ? 'Save changes' : 'Publish announcement'}
        tone={critical ? 'danger' : 'primary'}
        title={existing ? `Save “${title.trim()}”?` : `Publish “${title.trim()}”?`}
        confirmLabel={existing ? 'Save' : startsAt ? 'Schedule' : 'Publish now'}
        pendingLabel="Saving…"
        disabled={
          !ready ||
          createReceipt !== null ||
          editBlocked ||
          editBusy ||
          current?.status === 'WITHDRAWN'
        }
        onConfirm={async () => {
          if (existing) {
            if (!current || editInFlight.current || editLocked.current) return;
            editInFlight.current = true;
            setEditBusy(true);
            setResult(null);
            let outcome: AnnouncementActionResult;
            try {
              outcome = await updateAnnouncement(current, input());
            } catch {
              outcome = {
                check: true,
                error:
                  'The announcement change could not be confirmed. Read the current announcement before another decision.',
              };
            } finally {
              editInFlight.current = false;
              setEditBusy(false);
            }
            setResult(outcome);
            if (outcome.check) {
              editLocked.current = true;
              setEditBlocked(true);
              onUnconfirmed?.();
            }
            if (outcome.announcement && outcome.success) {
              setCurrent(outcome.announcement);
              setStartEdited(false);
              setEndEdited(false);
              onCurrent?.(outcome.announcement);
            }
            return;
          }
          if (createInFlightOrSettled.current) {
            return;
          }
          createInFlightOrSettled.current = true;
          setResult(null);
          const unconfirmed = () => {
            setCreateReceipt({ href: null });
            setResult({
              error:
                'The saved announcement could not be verified. Check the announcement list before trying again.',
            });
          };
          let outcome: Awaited<ReturnType<typeof createAnnouncement>>;
          try {
            outcome = await createAnnouncement(input());
          } catch {
            unconfirmed();
            return;
          }
          if (outcome?.kind === 'not_created') {
            createInFlightOrSettled.current = false;
            setResult(outcome.feedback);
            return;
          }
          if (outcome?.kind !== 'created' || !isUuid(outcome.announcementId)) {
            unconfirmed();
            return;
          }
          const href = `/announcements/${outcome.announcementId}`;
          setCreateReceipt({ href });
          setResult(outcome.feedback);
          // This exact detail is new. Use a document read so an interrupted client transition cannot
          // leave the operator on an enabled creation form after the write has been confirmed.
          window.location.assign(href);
        }}
      >
        <p>
          A <strong>{severity.toLowerCase()}</strong> notice for{' '}
          <strong>{reach(platforms, 'every platform')}</strong>, in{' '}
          <strong>{reach(splitList(countries), 'every country')}</strong>, for{' '}
          <strong>{reach(splitList(locales), 'every language')}</strong>.
        </p>
        <p>
          {existing && (!startEdited || !startsAt)
            ? `From existing start ${new Date(current?.startsAt ?? existing.startsAt).toLocaleString()}`
            : startsAt
              ? `From ${new Date(startsAt).toLocaleString()}`
              : 'From now'}
          {existing && !endEdited
            ? current?.endsAt
              ? ` until existing end ${new Date(current.endsAt).toLocaleString()}.`
              : ', until withdrawn.'
            : endsAt
              ? ` until ${new Date(endsAt).toLocaleString()}.`
              : ', until withdrawn.'}{' '}
          {critical || !dismissible ? 'Viewers cannot dismiss it.' : 'Viewers can dismiss it.'}
        </p>
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          <strong>{title.trim()}</strong>
          {'\n'}
          {body.trim()}
        </p>
      </ConfirmButton>
    </div>
  );
}
