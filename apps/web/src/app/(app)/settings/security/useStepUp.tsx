'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import type { ActionResult } from '../../actions';
import {
  beginPasskeyStepUp,
  finishPasskeyStepUp,
  stepUpWithCode,
  verifyCurrentStepUpScope,
  type StepUpProofResult,
} from './step-up-actions';
import { describeWebauthnError, getAssertion, webauthnSupported } from '@/lib/webauthn-client';
import { useT } from '@/i18n/client';

export interface Factors {
  code: boolean;
  passkey: boolean;
}

interface Scope {
  userId: string;
  binding: string;
}
interface ScopeContext {
  scope: Scope | null;
  acquire: (ticket: symbol) => boolean;
  release: (ticket: symbol) => void;
}
const Context = createContext<ScopeContext | null>(null);

/** The marker binds the rendered settings page to its own session; no credential is carried here. */
export function StepUpScopeProvider({
  scope,
  children,
}: {
  scope: Scope | null;
  children: ReactNode;
}) {
  const active = useRef<symbol | null>(null);
  const acquire = useCallback((ticket: symbol) => {
    if (active.current !== null) return false;
    active.current = ticket;
    return true;
  }, []);
  const release = useCallback((ticket: symbol) => {
    if (active.current === ticket) active.current = null;
  }, []);
  const value = useMemo(() => ({ scope, acquire, release }), [scope, acquire, release]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

interface Waiting {
  action: () => Promise<ActionResult>;
  resolve: (result: ActionResult) => void;
  scope: Scope;
  origin: string;
}

/** Only an explicit pre-execution step-up refusal may be retried, once, after a fresh proof. */
export function useStepUp(factors: Factors) {
  const t = useT();
  const context = useContext(Context);
  const [needed, setNeeded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [pending, startTransition] = useTransition();
  const waiting = useRef<Waiting | null>(null);
  const ticket = useRef<symbol | null>(null);
  const proofBusy = useRef(false);
  const retired = useRef(false);
  const mounted = useRef(true);
  const headingId = useId();
  const codeId = useId();

  const release = context?.release;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const request = waiting.current;
      waiting.current = null;
      request?.resolve({ ok: false, code: 'STEP_UP_CANCELLED' });
      if (ticket.current) release?.(ticket.current);
      ticket.current = null;
    };
  }, [release]);

  const stale = (): ActionResult => ({
    ok: false,
    code: 'STEP_UP_OWNER_STALE',
    error: t('security.stepUp.ownerStale'),
  });
  const uncertain = (): ActionResult => ({
    ok: false,
    code: 'STEP_UP_PROOF_UNCONFIRMED',
    error: t('security.stepUp.unconfirmed'),
  });

  const guard = useCallback(
    async <R extends ActionResult>(action: () => Promise<R>): Promise<R> => {
      if (!context?.scope || !mounted.current)
        return {
          ok: false,
          code: 'STEP_UP_OWNER_STALE',
          error: t('security.stepUp.ownerStale'),
        } as R;
      if (retired.current)
        return {
          ok: false,
          code: 'STEP_UP_PROOF_UNCONFIRMED',
          error: t('security.stepUp.unconfirmed'),
        } as R;
      const lock = Symbol();
      if (ticket.current || !context.acquire(lock))
        return { ok: false, code: 'STEP_UP_BUSY', error: t('security.stepUp.busy') } as R;
      ticket.current = lock;
      const scope = context.scope;
      const origin = window.location.href;
      try {
        const result = await action();
        if (!mounted.current || window.location.href !== origin)
          return {
            ok: false,
            code: 'STEP_UP_OWNER_STALE',
            error: t('security.stepUp.ownerStale'),
          } as R;
        if (result.ok || result.code !== 'STEP_UP_REQUIRED') return result;
        setError(null);
        setCode('');
        setNeeded(true);
        return await new Promise<R>((resolve) => {
          waiting.current = { action, scope, origin, resolve: (settled) => resolve(settled as R) };
        });
      } catch {
        retired.current = true;
        return {
          ok: false,
          code: 'STEP_UP_ACTION_UNCONFIRMED',
          error: t('security.stepUp.actionUnconfirmed'),
        } as R;
      } finally {
        context.release(lock);
        if (ticket.current === lock) ticket.current = null;
      }
    },
    [context, t],
  );

  const current = (request: Waiting) =>
    mounted.current && waiting.current === request && window.location.href === request.origin;
  const finish = (request: Waiting, result: ActionResult) => {
    if (waiting.current !== request) return;
    waiting.current = null;
    if (mounted.current) {
      setNeeded(false);
      setCode('');
      setError(null);
    }
    request.resolve(result);
  };

  const handleProofFailure = (request: Waiting, result: ActionResult, fallback: string) => {
    if (!current(request)) {
      retired.current = true;
      finish(request, stale());
      return;
    }
    if (
      result.code === 'STEP_UP_OWNER_STALE' ||
      result.code === 'STEP_UP_PROOF_UNCONFIRMED' ||
      result.code === 'STEP_UP_OPTIONS_UNCONFIRMED'
    ) {
      retired.current = true;
      finish(request, result.code === 'STEP_UP_OWNER_STALE' ? stale() : uncertain());
      return;
    }
    setError(result.error ?? fallback);
  };

  const retryAfterProof = async (request: Waiting, result: StepUpProofResult) => {
    if (!current(request)) {
      retired.current = true;
      finish(request, stale());
      return;
    }
    if (
      !result.ok ||
      typeof result.proof?.steppedUpAt !== 'string' ||
      !Number.isFinite(Date.parse(result.proof.steppedUpAt)) ||
      !Number.isSafeInteger(result.proof.validForSeconds) ||
      result.proof.validForSeconds <= 0
    ) {
      handleProofFailure(request, result.ok ? uncertain() : result, t('security.codeDidNotWork'));
      return;
    }
    // Recheck the session after the proof, before consuming the one protected retry.
    // Contact/passkey actions also pin the same owner within their own server request.
    const live = await verifyCurrentStepUpScope(request.scope.userId, request.scope.binding);
    if (!current(request) || !live.ok) {
      retired.current = true;
      finish(request, live.code === 'STEP_UP_READ_UNAVAILABLE' ? uncertain() : stale());
      return;
    }
    // Consume before awaiting, so duplicate proof completions cannot dispatch the action twice.
    waiting.current = null;
    setNeeded(false);
    setCode('');
    setError(null);
    try {
      const settled = await request.action();
      request.resolve(
        mounted.current && window.location.href === request.origin ? settled : stale(),
      );
    } catch {
      retired.current = true;
      request.resolve({
        ok: false,
        code: 'STEP_UP_ACTION_UNCONFIRMED',
        error: t('security.stepUp.actionUnconfirmed'),
      });
    }
  };

  const submitCode = () => {
    const request = waiting.current;
    const entered = code.replace(/\s/g, '');
    if (!request || proofBusy.current || entered.length < 6 || entered.length > 20 || !factors.code)
      return;
    if (!current(request)) {
      retired.current = true;
      finish(request, stale());
      return;
    }
    proofBusy.current = true;
    setError(null);
    setCode('');
    startTransition(async () => {
      try {
        const result = await stepUpWithCode(request.scope.userId, request.scope.binding, entered);
        if (!result.ok) {
          handleProofFailure(request, result, t('security.codeDidNotWork'));
          return;
        }
        await retryAfterProof(request, result);
      } catch {
        handleProofFailure(request, uncertain(), t('security.codeDidNotWork'));
      } finally {
        proofBusy.current = false;
      }
    });
  };

  const confirmWithPasskey = () => {
    const request = waiting.current;
    if (!request || proofBusy.current || !factors.passkey) return;
    if (!current(request)) {
      retired.current = true;
      finish(request, stale());
      return;
    }
    if (!webauthnSupported()) {
      setError(t('security.noPasskeySupport'));
      return;
    }
    proofBusy.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const begun = await beginPasskeyStepUp(request.scope.userId, request.scope.binding);
        if (!current(request)) {
          retired.current = true;
          finish(request, stale());
          return;
        }
        if (!begun.ok || !begun.options) {
          handleProofFailure(
            request,
            begun.ok ? uncertain() : begun,
            t('security.stepUp.passkeyStartError'),
          );
          return;
        }
        let response: string;
        try {
          response = await getAssertion(begun.options);
        } catch (caught) {
          if (current(request)) setError(describeWebauthnError(caught));
          else {
            retired.current = true;
            finish(request, stale());
          }
          return;
        }
        if (!current(request)) {
          retired.current = true;
          finish(request, stale());
          return;
        }
        const result = await finishPasskeyStepUp(
          request.scope.userId,
          request.scope.binding,
          begun.options.challenge,
          response,
        );
        if (!result.ok) {
          handleProofFailure(request, result, t('security.stepUp.passkeyFailed'));
          return;
        }
        await retryAfterProof(request, result);
      } catch {
        handleProofFailure(request, uncertain(), t('security.stepUp.passkeyFailed'));
      } finally {
        proofBusy.current = false;
      }
    });
  };

  const cancel = () => {
    const request = waiting.current;
    if (request && !proofBusy.current)
      finish(request, {
        ok: false,
        error: t('security.stepUp.cancelled'),
        code: 'STEP_UP_CANCELLED',
      });
  };

  const prompt = needed ? (
    <div
      role="group"
      aria-labelledby={headingId}
      className="mt-12 space-y-12 rounded-md border border-border bg-surface-sunken p-12"
    >
      <p id={headingId} className="text-sm font-semibold text-text">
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
            <label htmlFor={codeId} className="nx-label">
              {t('security.stepUp.codeLabel')}
            </label>
            <input
              id={codeId}
              value={code}
              onChange={(event) => {
                if (!proofBusy.current) setCode(event.target.value);
              }}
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
              disabled={pending}
            />
          </div>
          <button
            type="button"
            onClick={submitCode}
            disabled={
              pending || code.replace(/\s/g, '').length < 6 || code.replace(/\s/g, '').length > 20
            }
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
