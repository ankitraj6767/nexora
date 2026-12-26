'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { stepUpWithCode } from './step-up-actions';

/**
 * Runs a step-up-protected action, and asks for a factor only when the server says one is needed.
 *
 * `guard(action)` calls the action. If it comes back `needsStepUp`, the returned `prompt` renders an
 * inline "confirm it's you"; once the code is accepted the *same* action is retried automatically, so the
 * reviewer does not re-open a confirmation dialogue and re-type a justification for an action they have
 * already confirmed once.
 *
 * Mirrors `apps/web`'s hook of the same name, minus the passkey branch — see `step-up-actions.ts` for why
 * a console session never needs one here.
 *
 * <h2>Which actions it wraps</h2>
 * Only those the server declares `stepUpMinutes` on: an account state change and a role grant. Revoking a
 * role and ending sessions are deliberately *not* step-up protected on the server — removing access is the
 * safe direction — and wrapping them anyway would add a prompt the server never asks for.
 */
export function useStepUp() {
  const [needed, setNeeded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [pending, startTransition] = useTransition();
  const retry = useRef<(() => Promise<ActionResult>) | null>(null);
  const settle = useRef<((result: ActionResult) => void) | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const active = useRef(false);
  const submitting = useRef(false);

  // Focus follows the prompt: the dialogue that asked for it has just closed (see `guard`).
  useEffect(() => {
    if (needed) {
      field.current?.focus();
    }
  }, [needed]);

  const guard = useCallback(async (action: () => Promise<ActionResult>): Promise<ActionResult> => {
    if (active.current)
      return { error: 'Another confirmed action is already waiting for this check.' };
    active.current = true;
    let result: ActionResult;
    try {
      result = await action();
    } catch {
      active.current = false;
      return {
        actionUnconfirmed: true,
        error: 'The action could not be confirmed. Review its current state before trying again.',
      };
    }
    if (!result.needsStepUp || result.code !== 'STEP_UP_REQUIRED') {
      active.current = false;
      return result;
    }
    retry.current = action;
    setError(null);
    setCode('');
    setNeeded(true);
    /*
     * The action is usually running inside a `ConfirmButton`, whose modal `<dialog>` stays open until the
     * action settles — and a modal dialogue makes everything outside it inert, including this prompt. So
     * the open dialogue is closed here (its trigger stays disabled and pending until the retry settles),
     * or the code field could not be focused or typed into. `close()` does not fire `cancel`, so the
     * dialogue's in-flight guard is not involved.
     */
    document.querySelector<HTMLDialogElement>('dialog[open]')?.close();
    return new Promise<ActionResult>((resolve) => {
      settle.current = resolve;
    });
  }, []);

  const finish = (result: ActionResult) => {
    const resolve = settle.current;
    settle.current = null;
    retry.current = null;
    active.current = false;
    setNeeded(false);
    resolve?.(result);
  };

  const submit = () => {
    if (submitting.current || !retry.current || code.trim().length < 6) return;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      try {
        let result: ActionResult;
        try {
          result = await stepUpWithCode(code);
        } catch {
          finish({
            actionUnconfirmed: true,
            error: 'The factor could not be confirmed. No action was retried.',
          });
          return;
        }
        if (result.actionUnconfirmed) {
          finish(result);
          return;
        }
        if (result.error) {
          setError(result.error);
          return;
        }
        if (!result.success) {
          finish({
            actionUnconfirmed: true,
            error: 'The factor response could not be confirmed. No action was retried.',
          });
          return;
        }
        const action = retry.current;
        // Consume the pending retry before invoking it. Enter/button duplicates or a rejected transport
        // must not dispatch another potentially committed privileged action.
        retry.current = null;
        if (!action) {
          finish({ error: 'The confirmed action is no longer pending.' });
          return;
        }
        try {
          finish(await action());
        } catch {
          finish({
            actionUnconfirmed: true,
            error:
              'The action could not be confirmed after the factor check. Review its current state before trying again.',
          });
        }
      } finally {
        submitting.current = false;
      }
    });
  };

  const cancel = () => {
    if (!submitting.current) finish({ error: 'Cancelled. Nothing was changed.' });
  };

  const prompt = needed ? (
    <div
      role="group"
      aria-labelledby="step-up-heading"
      className="space-y-12 rounded-md border border-border bg-surface-sunken p-12"
    >
      <p id="step-up-heading" className="text-sm font-semibold text-text">
        Confirm it&rsquo;s you
      </p>
      <p className="text-xs text-text-muted">
        This change needs a fresh check of your second factor. It stays valid for 15 minutes, and
        the change you confirmed is applied as soon as the code is accepted.
      </p>
      <div className="flex flex-wrap items-end gap-8">
        <div className="min-w-0 flex-1">
          <label htmlFor="step-up-code" className="nx-label">
            Authenticator or recovery code
          </label>
          <input
            id="step-up-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
            autoComplete="one-time-code"
            inputMode="text"
            ref={field}
            maxLength={24}
            className="nx-input"
          />
        </div>
        <button
          type="button"
          onClick={submit}
          disabled={pending || code.trim().length < 6}
          className="nx-btn-primary"
        >
          {pending ? 'Checking…' : 'Confirm and apply'}
        </button>
        <button type="button" onClick={cancel} disabled={pending} className="nx-btn-ghost">
          Cancel
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  ) : null;

  return { guard, prompt };
}
