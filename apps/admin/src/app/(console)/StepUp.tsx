'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import type { ActionResult } from '@/lib/action-result';
import {
  stepUpWithCode,
  verifyStaffStepUpScope,
  readStaffStepUpMethods,
  beginStaffPasskeyStepUp,
  finishStaffPasskeyStepUp,
} from './step-up-actions';
import { useStaffStepUpScope } from './StaffStepUpScopeProvider';
import type { StaffStepUpScope } from '@/lib/staff-step-up-scope';
import {
  staffPasskeySupported,
  getStaffAssertion,
  describeStaffPasskeyError,
} from '@/lib/staff-webauthn';

/**
 * Runs a step-up-protected action, and asks for a factor only when the server says one is needed.
 *
 * `guard(action)` calls the action. If it comes back `needsStepUp`, the returned `prompt` renders an
 * inline "confirm it's you"; once an exact factor is accepted the *same* action is retried, so the
 * reviewer does not re-open a confirmation dialogue and re-type a justification for an action they have
 * already confirmed once.
 *
 * A stale staff view cannot confirm a factor or retry an action on a changed session.
 *
 * <h2>Which actions it wraps</h2>
 * Only those the server declares `stepUpMinutes` on: an account state change and a role grant. Revoking a
 * role and ending sessions are deliberately *not* step-up protected on the server — removing access is the
 * safe direction — and wrapping them anyway would add a prompt the server never asks for.
 */
export function useStepUp() {
  const scope = useStaffStepUpScope();
  const [methods, setMethods] = useState({ code: false, passkey: false });
  const pendingScope = useRef<StaffStepUpScope | null>(null);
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

  const guard = useCallback(
    async (action: () => Promise<ActionResult>): Promise<ActionResult> => {
      if (active.current)
        return { error: 'Another confirmed action is already waiting for this check.' };
      active.current = true;
      let result: ActionResult;
      try {
        const verified = await verifyStaffStepUpScope(scope);
        if (!verified.success) {
          active.current = false;
          return verified;
        }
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
      let available: Awaited<ReturnType<typeof readStaffStepUpMethods>>;
      try {
        available = await readStaffStepUpMethods(scope);
      } catch {
        active.current = false;
        return { error: 'The available factors could not be confirmed. No action was retried.' };
      }
      if (
        !available.success ||
        !available.methods ||
        (!available.methods.code && !available.methods.passkey)
      ) {
        active.current = false;
        return {
          error: available.error ?? 'No enrolled factor is available for this staff session.',
        };
      }
      retry.current = action;
      pendingScope.current = scope;
      setMethods(available.methods);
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
    },
    [scope],
  );

  const finish = (result: ActionResult) => {
    const resolve = settle.current;
    settle.current = null;
    retry.current = null;
    pendingScope.current = null;
    active.current = false;
    setNeeded(false);
    resolve?.(result);
  };

  const submit = (factor: 'code' | 'passkey') => {
    if (
      submitting.current ||
      !retry.current ||
      !pendingScope.current ||
      (factor === 'code' && (!methods.code || code.trim().length < 6)) ||
      (factor === 'passkey' && !methods.passkey)
    )
      return;
    const factorScope = pendingScope.current;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      try {
        let result: ActionResult;
        try {
          if (factor === 'code') {
            result = await stepUpWithCode(code, factorScope);
          } else {
            if (!staffPasskeySupported()) {
              setError(
                'Passkeys are unavailable on this browser or console address. Use a supported secure browser.',
              );
              return;
            }
            const started = await beginStaffPasskeyStepUp(factorScope);
            if (started.actionUnconfirmed) {
              finish(started);
              return;
            }
            if (started.error) {
              setError(started.error);
              return;
            }
            if (!started.options || !started.success) {
              finish({
                actionUnconfirmed: true,
                error: 'The passkey options could not be confirmed. No action was retried.',
              });
              return;
            }
            let response: string;
            try {
              response = await getStaffAssertion(started.options);
            } catch (error) {
              setError(describeStaffPasskeyError(error));
              return;
            }
            result = await finishStaffPasskeyStepUp(
              factorScope,
              started.options.challenge,
              response,
            );
          }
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
        // Recheck the same session before dispatching the already-confirmed action, even after valid UV.
        let verified: ActionResult;
        try {
          verified = await verifyStaffStepUpScope(factorScope);
        } catch {
          verified = {
            actionUnconfirmed: true,
            error: 'The staff session could not be confirmed. No action was retried.',
          };
        }
        if (!verified.success) {
          finish(verified);
          return;
        }
        const action = retry.current;
        retry.current = null; // Consume before invoking; duplicate clicks must never dispatch a second write.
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
        the change you confirmed is applied after the factor is accepted.
      </p>
      {methods.passkey ? (
        <button
          type="button"
          onClick={() => submit('passkey')}
          disabled={pending}
          className="nx-btn-primary"
        >
          {pending ? 'Checking…' : 'Use passkey and apply'}
        </button>
      ) : null}
      <div className="flex flex-wrap items-end gap-8">
        {methods.code ? (
          <>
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
                    submit('code');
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
              onClick={() => submit('code')}
              disabled={pending || code.trim().length < 6}
              className="nx-btn-primary"
            >
              {pending ? 'Checking…' : 'Confirm and apply'}
            </button>
          </>
        ) : null}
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
