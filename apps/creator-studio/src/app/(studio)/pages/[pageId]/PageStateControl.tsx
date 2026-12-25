'use client';
import { useRef, useState } from 'react';
import { PageStatePill } from '@/components/ui';
import { setPageState, readManagedPage, type PageFormState } from '../actions';
import { samePage, type ManagedPage } from '../page-receipt';
import type { PageState } from '@/lib/types';
export function PageStateControl({ page }: { page: ManagedPage }) {
  const [current, setCurrent] = useState(page);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<PageFormState>({});
  const [pending, setPending] = useState(false);
  const gate = useRef(false);
  const [attempt, setAttempt] = useState<PageState | null>(null);
  const target = current.state === 'PUBLISHED' ? 'UNPUBLISHED' : 'PUBLISHED';
  const label = target === 'PUBLISHED' ? 'Publish' : 'Unpublish';
  const [notice, setNotice] = useState<string | null>(null);
  function accepted(saved: ManagedPage) {
    setCurrent(saved);
    setNotice(saved.state === 'PUBLISHED' ? 'Page published.' : 'Page unpublished.');
    setResult({});
    setAttempt(null);
    setConfirming(false);
  }
  async function run() {
    if (gate.current || !confirming || result.check) return;
    gate.current = true;
    setPending(true);
    setNotice(null);
    setAttempt(target);
    try {
      const outcome = await setPageState(current, target);
      if (outcome.saved) accepted(outcome.saved);
      else setResult(outcome);
    } catch {
      setResult({
        error:
          'The publication change could not be confirmed. Check the current state before trying again.',
        check: true,
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function check() {
    if (gate.current || !result.check) return;
    gate.current = true;
    setPending(true);
    try {
      const outcome = await readManagedPage(current.id);
      if (outcome.saved && samePage(current, outcome.saved)) {
        if (outcome.saved.state === attempt) accepted(outcome.saved);
        else {
          setCurrent(outcome.saved);
          setAttempt(null);
          setConfirming(false);
          setResult({
            error: 'The page’s current state differs. Review it before making another change.',
          });
        }
      } else setResult({ error: 'The current page state could not be confirmed.', check: true });
    } catch {
      setResult({ error: 'The current page state could not be confirmed.', check: true });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-8">
      <PageStatePill state={current.state} />
      {notice && (
        <p role="status" className="text-xs text-success">
          {notice}
        </p>
      )}
      {result.error && (
        <p role="alert" className="text-xs text-danger">
          {result.error}
        </p>
      )}
      {result.check ? (
        <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
          Check page state
        </button>
      ) : confirming ? (
        <div role="group" aria-label="Confirm page state" className="flex flex-wrap gap-8">
          <span className="text-xs">
            {target === 'PUBLISHED'
              ? 'Make this page visible to the public?'
              : 'Take this page down from public view?'}
          </span>
          <button type="button" className="nx-btn-primary" disabled={pending} onClick={run}>
            {pending ? 'Working…' : `Confirm ${label.toLowerCase()}`}
          </button>
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={pending}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={pending}
          className="nx-btn-secondary"
          onClick={() => {
            setConfirming(true);
            setNotice(null);
            setResult({});
          }}
        >
          {label}
        </button>
      )}
      {(notice ?? result.check) && (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending}
          onClick={() => window.location.reload()}
        >
          Refresh page
        </button>
      )}
    </div>
  );
}
