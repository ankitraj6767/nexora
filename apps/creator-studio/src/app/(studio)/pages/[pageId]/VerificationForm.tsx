'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { requestVerification, type VerificationState } from '../actions';
export function VerificationForm({ pageId }: { pageId: string }) {
  const [evidence, setEvidence] = useState('');
  const [state, setState] = useState<VerificationState>({});
  const [pending, setPending] = useState(false);
  const gate = useRef(false);
  async function submit() {
    if (gate.current || state.check || state.requestId) return;
    gate.current = true;
    setPending(true);
    setState({});
    try {
      setState(await requestVerification(pageId, evidence));
    } catch {
      setState({
        error:
          'The verification request could not be confirmed. Review request history before retrying.',
        check: true,
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  return (
    <form
      className="space-y-12"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {state.error && (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      )}
      {state.requestId && (
        <p role="status" className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
          Verification request submitted.
        </p>
      )}
      <label htmlFor="evidence" className="nx-label">
        Supporting evidence
      </label>
      <textarea
        id="evidence"
        name="evidence"
        rows={4}
        className="nx-input resize-y"
        placeholder="One link or reference per line"
        value={evidence}
        disabled={pending || Boolean(state.check ?? state.requestId)}
        onChange={(event) => setEvidence(event.target.value)}
      />
      <p className="text-xs text-text-subtle">
        Up to 10 references, each up to 500 characters, that establish this page represents a real,
        notable entity.
      </p>
      {state.requestId || state.check ? (
        <Link
          href={`/pages/${pageId}`}
          className="nx-btn-secondary"
          target="_blank"
          rel="noopener noreferrer"
        >
          Review verification history
        </Link>
      ) : (
        <button type="submit" className="nx-btn-secondary" disabled={pending}>
          {pending ? 'Submitting…' : 'Request verification'}
        </button>
      )}
    </form>
  );
}
