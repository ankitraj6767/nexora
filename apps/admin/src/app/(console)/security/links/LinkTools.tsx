'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, NOTE_MIN, REASON_MAX } from '@/lib/limits';
import type { LinkCheckResult, LinkReputationEntry, LinkVerdict } from '@/lib/types';
import { ConfirmButton, Feedback } from '../../Confirm';
import { NoteAction } from '../../NoteAction';
import { addLinkEntry, checkLink, deleteLinkEntry, updateLinkEntry } from '../actions';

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
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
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

  return (
    <div className="space-y-12 p-16">
      <Feedback result={result} />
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
        disabled={!domain.trim() || reason.trim().length < NOTE_MIN}
        onConfirm={async () => {
          setResult(null);
          const outcome = await addLinkEntry(domain, verdict, reason, toInstant(expires));
          setResult(outcome);
          if (outcome.success) {
            setDomain('');
            setReason('');
            setExpires('');
            router.refresh();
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
  const [result, setResult] = useState<ActionResult | null>(null);

  return (
    <div className="grid gap-24 md:grid-cols-2">
      <div className="space-y-12">
        <Feedback result={result} />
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
            onChange={(event) => setExpires(event.target.value)}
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
          disabled={reason.trim().length < NOTE_MIN}
          onConfirm={async () => {
            setResult(null);
            const outcome = await updateLinkEntry(entry.id, verdict, reason, toInstant(expires));
            setResult(outcome);
            if (outcome.success) {
              router.refresh();
            }
          }}
        >
          <p>
            <code>{entry.domain}</code> goes from <strong>{entry.verdict}</strong> to{' '}
            <strong>{verdict}</strong>
            {expires ? `, until ${new Date(expires).toLocaleString()}` : ', with no expiry'}.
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
          run={(note) => deleteLinkEntry(entry.id, note)}
          onDone={() => router.refresh()}
        />
      </div>
    </div>
  );
}
