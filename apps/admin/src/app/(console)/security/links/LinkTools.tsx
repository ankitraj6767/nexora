'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, NOTE_MIN, REASON_MAX } from '@/lib/limits';
import type { LinkCheckResult, LinkReputationEntry, LinkVerdict } from '@/lib/types';
import { ConfirmButton, Feedback } from '../../Confirm';
import { NoteAction } from '../../NoteAction';
import {
  addLinkEntry,
  checkLink,
  deleteLinkEntry,
  readLinkEntry,
  updateLinkEntry,
  type LinkActionResult,
} from '../actions';

const VERDICTS: { value: LinkVerdict; label: string; note: string }[] = [
  {
    value: 'BLOCKED',
    label: 'Blocked',
    note: 'Writes that check link reputation treat it as blocked.',
  },
  {
    value: 'SUSPICIOUS',
    label: 'Suspicious',
    note: 'Not blocked; flagged as suspicious to the write paths.',
  },
  {
    value: 'ALLOWED',
    label: 'Allowed',
    note: 'Overrides a block or suspicion on a parent domain.',
  },
];

function toLocalInput(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toInstant(local: string): string {
  if (!local) {
    return '';
  }
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? local : date.toISOString();
}

/** "What would this link be judged as right now, and which entry decides it." Read-only. */
export function LinkCheck() {
  const id = useId();
  const [url, setUrl] = useState('');
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<(ActionResult & { check?: LinkCheckResult }) | null>(null);

  return (
    <form
      className="space-y-12 p-16"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setResult(await checkLink(url));
        setPending(false);
      }}
    >
      <div className="flex flex-wrap items-end gap-8">
        <div className="min-w-0 flex-1">
          <label htmlFor={`${id}-url`} className="nx-label">
            Link or domain
          </label>
          <input
            id={`${id}-url`}
            className="nx-input"
            value={url}
            maxLength={2048}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/path"
          />
        </div>
        <button type="submit" className="nx-btn-secondary" disabled={pending || !url.trim()}>
          {pending ? 'Checking…' : 'Check'}
        </button>
      </div>
      {result?.error ? <Feedback result={result} /> : null}
      {result?.check ? (
        <div
          role="status"
          className="rounded-md border border-border bg-surface-sunken p-12 text-sm"
        >
          <p>
            <code>{result.check.host}</code>{' '}
            {result.check.verdict === 'NONE' ? (
              'has no reputation entry'
            ) : (
              <>
                is judged <strong>{result.check.verdict}</strong>
              </>
            )}
            {result.check.matched ? (
              <>
                {' '}
                by the entry for <code>{result.check.matched.domain}</code>:{' '}
                {result.check.matched.reason}
              </>
            ) : (
              ': nothing on the list matches it or a parent domain.'
            )}
          </p>
          <p className="mt-4 text-xs text-text-subtle">
            Checked, most specific first: {result.check.candidates.join(', ')}
          </p>
        </div>
      ) : null}
    </form>
  );
}

/** Adds a domain to the list. */
export function AddLinkEntry() {
  const id = useId();
  const router = useRouter();
  const [domain, setDomain] = useState('');
  const [verdict, setVerdict] = useState<LinkVerdict>('BLOCKED');
  const [reason, setReason] = useState('');
  const [expires, setExpires] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [review, setReview] = useState<LinkCheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const locked = useRef(false);
  const [reviewDomain, setReviewDomain] = useState('');
  const readCurrent = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await checkLink(reviewDomain);
      if (
        !response.check?.host ||
        !Array.isArray(response.check.candidates) ||
        response.check.candidates[0] !== response.check.host
      ) {
        setResult({
          error: response.error ?? 'The current domain could not be read. Try the read again.',
        });
        return;
      }
      setReview(response.check);
      setResult({
        error:
          'The earlier write is not confirmed. Review the current reputation and retained draft before deciding.',
      });
      locked.current = false;
      setBlocked(false);
      router.refresh();
    } catch {
      setResult({ error: 'The current reputation could not be read. Try the read again.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="space-y-12 p-16">
      <Feedback result={result} />
      {blocked ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={busy}
          onClick={() => void readCurrent()}
        >
          Read current reputation
        </button>
      ) : null}
      {review ? (
        <p role="status" className="text-xs text-text-muted">
          Current reputation for <code>{review.host}</code>: {review.verdict}
          {review.matched ? ` (by ${review.matched.domain})` : ''}. This is a read only, not
          confirmation of the earlier write.
        </p>
      ) : null}
      <div className="grid gap-12 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-domain`} className="nx-label">
            Domain
          </label>
          <input
            id={`${id}-domain`}
            className="nx-input"
            maxLength={2048}
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
            aria-invalid={Boolean(result?.fieldErrors?.domain)}
            aria-describedby={`${id}-domain-hint${result?.fieldErrors?.domain ? ` ${id}-domain-error` : ''}`}
          />
          <p id={`${id}-domain-hint`} className="mt-4 text-xs text-text-subtle">
            A domain or a URL. Stored canonical: punycode, lower case, no www. It also covers every
            subdomain.
          </p>
          {result?.fieldErrors?.domain ? (
            <p id={`${id}-domain-error`} className="mt-4 text-xs text-danger">
              {result.fieldErrors.domain}
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor={`${id}-expires`} className="nx-label">
            Expires (optional)
          </label>
          <input
            id={`${id}-expires`}
            type="datetime-local"
            className="nx-input"
            value={expires}
            onChange={(event) => setExpires(event.target.value)}
          />
        </div>
      </div>
      <fieldset>
        <legend className="nx-label">Verdict</legend>
        <div className="flex flex-wrap gap-16">
          {VERDICTS.map((option) => (
            <label key={option.value} className="flex max-w-xs items-start gap-8 text-sm">
              <input
                type="radio"
                name={`${id}-verdict`}
                className="nx-focusable mt-4"
                checked={verdict === option.value}
                onChange={() => setVerdict(option.value)}
              />
              <span>
                <span className="font-medium text-text">{option.label}</span>
                <span className="block text-xs text-text-muted">{option.note}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor={`${id}-reason`} className="nx-label">
          Reason (at least {NOTE_MIN} characters)
        </label>
        <textarea
          id={`${id}-reason`}
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      <ConfirmButton
        label="Add entry"
        tone={verdict === 'BLOCKED' ? 'danger' : 'primary'}
        title={`Mark ${domain.trim()} as ${verdict.toLowerCase()}?`}
        confirmLabel="Add"
        pendingLabel="Adding…"
        disabled={blocked || busy || !domain.trim() || reason.trim().length < NOTE_MIN}
        onConfirm={async () => {
          if (locked.current || inFlight.current) return;
          inFlight.current = true;
          setBusy(true);
          setReview(null);
          setResult(null);
          setReviewDomain(domain);
          let outcome: LinkActionResult;
          try {
            outcome = await addLinkEntry(domain, verdict, reason, toInstant(expires));
          } catch {
            outcome = {
              check: true,
              error:
                'The entry action could not be confirmed. Read the current reputation before another decision.',
            };
          } finally {
            inFlight.current = false;
            setBusy(false);
          }
          setResult(outcome);
          if (outcome.success && outcome.entry) {
            setDomain('');
            setReason('');
            setExpires('');
            router.refresh();
          } else if (outcome.check) {
            locked.current = true;
            setBlocked(true);
          }
        }}
      >
        <p>
          <code>{domain.trim()}</code> and every subdomain become <strong>{verdict}</strong>
          {expires ? ` until ${new Date(expires).toLocaleString()}` : ''}.{' '}
          {VERDICTS.find((option) => option.value === verdict)?.note}
        </p>
      </ConfirmButton>
    </div>
  );
}

/** Edits or removes one entry. */
export function EditLinkEntry({ entry }: { entry: LinkReputationEntry }) {
  const id = useId();
  const router = useRouter();
  const [verdict, setVerdict] = useState<LinkVerdict>(entry.verdict);
  const [reason, setReason] = useState(entry.reason);
  const [expires, setExpires] = useState(toLocalInput(entry.expiresAt));
  const [expiryEdited, setExpiryEdited] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [current, setCurrent] = useState(entry);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const locked = useRef(false);
  const run = async (action: () => Promise<LinkActionResult>) => {
    if (locked.current || inFlight.current)
      return { error: 'Read the current entry before another decision.' };
    inFlight.current = true;
    setBusy(true);
    let outcome: LinkActionResult;
    try {
      outcome = await action();
    } catch {
      outcome = {
        check: true,
        error:
          'The entry action could not be confirmed. Read the current entry before another decision.',
      };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
    if (outcome.success || outcome.check) {
      locked.current = true;
      setBlocked(true);
    }
    if (outcome.entry) setCurrent(outcome.entry);
    return outcome;
  };
  const readCurrent = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await readLinkEntry(current);
      if (!response.entry) {
        setResult({ error: response.error ?? 'The current entry could not be read.' });
        return;
      }
      setCurrent(response.entry);
      if (!expiryEdited) setExpires(toLocalInput(response.entry.expiresAt));
      setResult({ success: 'Current entry read. Review the retained draft before deciding.' });
      locked.current = false;
      setBlocked(false);
    } catch {
      setResult({ error: 'The current entry could not be read. Try the read again.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
      router.refresh();
    }
  };

  return (
    <div className="grid gap-24 md:grid-cols-2">
      <div className="space-y-12">
        <Feedback result={result} />
        <p className="text-xs text-text-muted">
          Current: {current.verdict} · {current.reason}
          {current.expiresAt
            ? ` · expires ${new Date(current.expiresAt).toLocaleString()}`
            : ' · no expiry'}
        </p>
        {blocked ? (
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={busy}
            onClick={() => void readCurrent()}
          >
            Read current entry
          </button>
        ) : null}
        <div>
          <label htmlFor={`${id}-verdict`} className="nx-label">
            Verdict
          </label>
          <select
            id={`${id}-verdict`}
            className="nx-input"
            value={verdict}
            onChange={(event) => setVerdict(event.target.value as LinkVerdict)}
          >
            {VERDICTS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-expires`} className="nx-label">
            Expires (empty for never)
          </label>
          <input
            id={`${id}-expires`}
            type="datetime-local"
            className="nx-input"
            value={expires}
            onChange={(event) => {
              setExpires(event.target.value);
              setExpiryEdited(true);
            }}
          />
        </div>
        <div>
          <label htmlFor={`${id}-reason`} className="nx-label">
            Reason
          </label>
          <textarea
            id={`${id}-reason`}
            className="nx-input"
            rows={2}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <ConfirmButton
          label="Save entry"
          tone="primary"
          title={`Save ${entry.domain}?`}
          confirmLabel="Save"
          pendingLabel="Saving…"
          disabled={blocked || busy || reason.trim().length < NOTE_MIN}
          onConfirm={async () => {
            setResult(null);
            const outcome = await run(() =>
              updateLinkEntry(
                current,
                verdict,
                reason,
                expiryEdited ? toInstant(expires) : undefined,
              ),
            );
            setResult(outcome);
            if (outcome.success) {
              router.refresh();
            }
          }}
        >
          <p>
            <code>{entry.domain}</code> goes from <strong>{current.verdict}</strong> to{' '}
            <strong>{verdict}</strong>
            {!expiryEdited
              ? ', retaining the current expiry'
              : expires
                ? `, until ${new Date(expires).toLocaleString()}`
                : ', with no expiry'}
            .
          </p>
        </ConfirmButton>
      </div>
      <div className="space-y-8">
        <h4 className="text-sm font-semibold text-text">Remove</h4>
        <NoteAction
          label="Remove entry"
          title={`Remove ${entry.domain}?`}
          confirmLabel="Remove"
          tone="danger"
          noteLabel="Why"
          minLength={JUSTIFICATION_MIN}
          maxLength={REASON_MAX}
          consequence={
            <p>
              Links to <code>{entry.domain}</code> are judged by whatever broader entry remains, or
              allowed if none does.
            </p>
          }
          disabled={blocked || busy}
          run={(note) => run(() => deleteLinkEntry(current, note))}
          onDone={() => router.refresh()}
        />
      </div>
    </div>
  );
}
