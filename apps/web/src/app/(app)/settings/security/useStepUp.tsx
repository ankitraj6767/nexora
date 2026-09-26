'use client';

import { useCallback, useRef, useState, useTransition } from 'react';
import type { ActionResult } from '../../actions';
import { beginPasskeyStepUp, finishPasskeyStepUp, stepUpWithCode } from './security-actions';
import { describeWebauthnError, getAssertion, webauthnSupported } from '@/lib/webauthn-client';

export interface Factors {
  /** An authenticator app or recovery codes are enrolled, so a typed code can step up. */
  code: boolean;
  /** A passkey is enrolled and this deployment can run a ceremony. */
  passkey: boolean;
}

/**
 * Runs a step-up-protected action, and asks for a factor only when the server says one is needed.
 *
 * `guard(action)` calls the action. If it comes back `STEP_UP_REQUIRED`, the returned `prompt` renders an
 * inline "confirm it's you" with the factors this account actually has; once the step-up succeeds the
 * same action is retried automatically, so the user does not have to press the button a second time.
 *
 * An account with no second factor cannot step up at all — the server accepts a factor, never the password
 * already in the session — and the prompt says that plainly rather than offering a box that cannot work.
 */
export function useStepUp(factors: Factors) {
  const [needed, setNeeded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [pending, startTransition] = useTransition();
  const retry = useRef<(() => Promise<ActionResult>) | null>(null);
  const settle = useRef<((result: ActionResult) => void) | null>(null);

  const guard = useCallback(
    async <R extends ActionResult>(action: () => Promise<R>): Promise<R> => {
      const result = await action();
      if (result.code !== 'STEP_UP_REQUIRED') {
        return result;
      }
      retry.current = action;
      setError(null);
      setCode('');
      setNeeded(true);
      // Resolves when the retried action finishes (the same action, so the same result type), or with a
      // cancellation if the user gives up — which carries no extra fields, hence the cast.
      return new Promise<R>((resolve) => {
        settle.current = (settled) => resolve(settled as R);
      });
    },
    [],
  );

  const finish = (result: ActionResult) => {
    setNeeded(false);
    settle.current?.(result);
    settle.current = null;
    retry.current = null;
  };

  const retryAfterStepUp = async () => {
    const action = retry.current;
    if (action) {
      finish(await action());
    }
  };

  const submitCode = () => {
    setError(null);
    startTransition(async () => {
      const result = await stepUpWithCode(code);
      if (!result.ok) {
        setError(result.error ?? 'That code did not work.');
        return;
      }
      await retryAfterStepUp();
    });
  };

  const confirmWithPasskey = () => {
    setError(null);
    if (!webauthnSupported()) {
      setError('This browser does not support passkeys.');
      return;
    }
    startTransition(async () => {
      const begun = await beginPasskeyStepUp();
      if (!begun.ok || !begun.options) {
        setError(begun.error ?? 'We could not start the passkey check.');
        return;
      }
      let response: string;
      try {
        response = await getAssertion(begun.options);
      } catch (caught) {
        setError(describeWebauthnError(caught));
        return;
      }
      const result = await finishPasskeyStepUp(response);
      if (!result.ok) {
        setError(result.error ?? 'Your passkey could not be verified.');
        return;
      }
      await retryAfterStepUp();
    });
  };

  const cancel = () =>
    finish({
      ok: false,
      error: 'Cancelled. Nothing was changed.',
      code: 'STEP_UP_CANCELLED',
    });

  const prompt = needed ? (
    <div
      role="group"
      aria-labelledby="step-up-heading"
      className="mt-12 space-y-12 rounded-md border border-border bg-surface-sunken p-12"
    >
      <p id="step-up-heading" className="text-sm font-semibold text-text">
        Confirm it’s you
      </p>
      {factors.code || factors.passkey ? (
        <p className="text-xs text-text-muted">
          This change needs a fresh check of your second factor. It stays valid for 15 minutes.
        </p>
      ) : (
        <p className="text-xs text-text-muted">
          This change needs a second factor, and your account does not have one yet. Set up an
          authenticator app or a passkey above, then try again.
        </p>
      )}

      {factors.passkey ? (
        <button
          type="button"
          onClick={confirmWithPasskey}
          disabled={pending}
          className="nx-btn-secondary w-full"
        >
          Use a passkey
        </button>
      ) : null}

      {factors.code ? (
        <div className="flex items-end gap-8">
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
                  submitCode();
                }
              }}
              autoComplete="one-time-code"
              inputMode="text"
              maxLength={24}
              className="nx-input"
            />
          </div>
          <button
            type="button"
            onClick={submitCode}
            disabled={pending || code.trim().length < 6}
            className="nx-btn-primary"
          >
            <span aria-live="polite">{pending ? 'Checking…' : 'Confirm'}</span>
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <button type="button" onClick={cancel} disabled={pending} className="nx-btn-ghost">
        Cancel
      </button>
    </div>
  ) : null;

  return { guard, prompt };
}
