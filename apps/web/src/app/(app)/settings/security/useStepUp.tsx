'use client';

import { useCallback, useRef, useState, useTransition } from 'react';
import type { ActionResult } from '../../actions';
import { beginPasskeyStepUp, finishPasskeyStepUp, stepUpWithCode } from './security-actions';
import { describeWebauthnError, getAssertion, webauthnSupported } from '@/lib/webauthn-client';
import { useT } from '@/i18n/client';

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
  const t = useT();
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
        setError(result.error ?? t('security.codeDidNotWork'));
        return;
      }
      await retryAfterStepUp();
    });
  };

  const confirmWithPasskey = () => {
    setError(null);
    if (!webauthnSupported()) {
      setError(t('security.noPasskeySupport'));
      return;
    }
    startTransition(async () => {
      const begun = await beginPasskeyStepUp();
      if (!begun.ok || !begun.options) {
        setError(begun.error ?? t('security.stepUp.passkeyStartError'));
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
        setError(result.error ?? t('security.stepUp.passkeyFailed'));
        return;
      }
      await retryAfterStepUp();
    });
  };

  const cancel = () =>
    finish({
      ok: false,
      error: t('security.stepUp.cancelled'),
      code: 'STEP_UP_CANCELLED',
    });

  const prompt = needed ? (
    <div
      role="group"
      aria-labelledby="step-up-heading"
      className="mt-12 space-y-12 rounded-md border border-border bg-surface-sunken p-12"
    >
      <p id="step-up-heading" className="text-sm font-semibold text-text">
        {t('security.stepUp.heading')}
      </p>
      {factors.code || factors.passkey ? (
        <p className="text-xs text-text-muted">{t('security.stepUp.fresh')}</p>
      ) : (
        <p className="text-xs text-text-muted">{t('security.stepUp.noFactor')}</p>
      )}

      {factors.passkey ? (
        <button
          type="button"
          onClick={confirmWithPasskey}
          disabled={pending}
          className="nx-btn-secondary w-full"
        >
          {t('security.stepUp.usePasskey')}
        </button>
      ) : null}

      {factors.code ? (
        <div className="flex items-end gap-8">
          <div className="min-w-0 flex-1">
            <label htmlFor="step-up-code" className="nx-label">
              {t('security.stepUp.codeLabel')}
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
            <span aria-live="polite">
              {pending ? t('security.checking') : t('security.stepUp.confirm')}
            </span>
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <button type="button" onClick={cancel} disabled={pending} className="nx-btn-ghost">
        {t('common.cancel')}
      </button>
    </div>
  ) : null;

  return { guard, prompt };
}
