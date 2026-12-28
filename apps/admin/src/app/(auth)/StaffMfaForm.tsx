'use client';

import { useRef, useState } from 'react';
import {
  beginStaffPasskeySignIn,
  finishStaffPasskeySignIn,
  completeMfa,
  cancelStaffMfa,
  type AuthFormState,
} from './actions';
import type { StaffFactor } from '@/lib/staff-mfa';
import {
  staffPasskeySupported,
  describeStaffPasskeyError,
  getStaffAssertion,
} from '@/lib/staff-webauthn';
import { safeReturnPath } from '@/lib/validate';

const LOST =
  'Sign-in could not be confirmed. Reload sign-in and check whether a session was opened.';

/** A single shared gate covers the code and passkey: one explicit factor action at a time. */
export function StaffMfaForm({
  methods,
  passkeysAvailable,
  returnTo,
}: {
  methods: readonly StaffFactor[];
  passkeysAvailable: boolean;
  returnTo?: string;
}) {
  const [result, setResult] = useState<AuthFormState>({});
  const [pending, setPending] = useState<'code' | 'passkey' | 'cancel' | null>(null);
  const locked = useRef(false);
  const mustRestart = useRef(false);
  const offersPasskey = methods.includes('webauthn');
  const offersCode = methods.includes('totp') || methods.includes('recovery-code');

  function settle(outcome: AuthFormState) {
    if (outcome.authenticated) {
      const destination = safeReturnPath(outcome.redirectTo);
      if (!destination) throw new Error('Missing authenticated destination');
      window.location.assign(destination);
      return; // Keep the gate closed until the native navigation.
    }
    if (!outcome.error) throw new Error('Missing sign-in receipt');
    if (outcome.restartRequired) mustRestart.current = true;
    setResult(outcome);
  }
  async function runCode(form: FormData) {
    if (locked.current || mustRestart.current || result.restartRequired) return;
    locked.current = true;
    setPending('code');
    setResult({});
    let navigating = false;
    try {
      const outcome = await completeMfa({}, form);
      settle(outcome);
      navigating = outcome.authenticated === true;
    } catch {
      mustRestart.current = true;
      setResult({ error: LOST, restartRequired: true });
    } finally {
      if (!navigating) {
        locked.current = false;
        setPending(null);
      }
    }
  }
  async function runPasskey() {
    if (locked.current || mustRestart.current || result.restartRequired) return;
    if (!staffPasskeySupported()) {
      setResult({
        error:
          'Passkeys are not supported by this browser or console address. Use a supported secure browser or ask your administrator.',
      });
      return;
    }
    locked.current = true;
    setPending('passkey');
    setResult({});
    let navigating = false;
    try {
      const started = await beginStaffPasskeySignIn();
      if (!started.ok) {
        if (started.restartRequired) mustRestart.current = true;
        setResult({ error: started.error, restartRequired: started.restartRequired });
        return;
      }
      let response: string;
      try {
        response = await getStaffAssertion(started.options);
      } catch (error) {
        setResult({ error: describeStaffPasskeyError(error) });
        return;
      }
      const outcome = await finishStaffPasskeySignIn(response);
      settle(outcome);
      navigating = outcome.authenticated === true;
    } catch {
      mustRestart.current = true;
      setResult({ error: LOST, restartRequired: true });
    } finally {
      if (!navigating) {
        locked.current = false;
        setPending(null);
      }
    }
  }
  async function restart() {
    if (locked.current) return;
    locked.current = true;
    setPending('cancel');
    try {
      const outcome = await cancelStaffMfa(returnTo);
      const destination = safeReturnPath(outcome.redirectTo);
      if (destination) {
        window.location.assign(destination);
        return;
      }
      mustRestart.current = true;
      setResult({
        error: outcome.error ?? 'Could not clear the pending sign-in. Reload sign-in.',
        restartRequired: true,
      });
    } catch {
      mustRestart.current = true;
      setResult({
        error: 'Could not clear the pending sign-in. Reload sign-in.',
        restartRequired: true,
      });
    }
    locked.current = false;
    setPending(null);
  }

  const blocked = pending !== null || result.restartRequired === true;
  return (
    <div className="space-y-16">
      <div>
        <h1 className="text-xl">Confirm it&rsquo;s you</h1>
        <p className="mt-4 text-sm text-text-muted">
          Staff accounts require a second factor on every sign-in.
        </p>
        <p className="mt-8 text-xs text-text-subtle">
          Password recovery does not replace your required second factor. If the required registered
          factor is unavailable, contact your organisation’s authorised administrator.
        </p>
      </div>
      {result.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {result.error}
        </p>
      ) : null}
      {offersPasskey && passkeysAvailable ? (
        <div className="space-y-4">
          <button
            type="button"
            className="nx-btn-primary w-full"
            disabled={blocked}
            onClick={() => void runPasskey()}
          >
            {pending === 'passkey' ? 'Checking passkey…' : 'Use passkey'}
          </button>
          <p className="text-xs text-text-subtle">
            Use your registered passkey or security key. Hardware-required staff roles must sign in
            with this factor.
          </p>
        </div>
      ) : offersPasskey ? (
        <p className="text-xs text-warning">
          Passkeys are not configured for this deployment. Ask your administrator if your role
          requires one.
        </p>
      ) : null}
      {offersCode ? (
        <form
          className="space-y-12"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!blocked) void runCode(new FormData(event.currentTarget));
          }}
        >
          <div>
            <label htmlFor="code" className="nx-label">
              Authentication code
            </label>
            <input
              id="code"
              name="code"
              className="nx-input"
              autoComplete="one-time-code"
              inputMode="numeric"
              disabled={blocked}
              autoFocus={!offersPasskey}
              required
            />
            <p className="mt-4 text-xs text-text-subtle">
              Enter the six-digit code from your authenticator, or one of your recovery codes.
            </p>
          </div>
          <button
            type="submit"
            className={
              offersPasskey && passkeysAvailable
                ? 'nx-btn-secondary w-full'
                : 'nx-btn-primary w-full'
            }
            disabled={blocked}
          >
            {pending === 'code' ? 'Verifying…' : 'Verify'}
          </button>
        </form>
      ) : null}
      <button
        type="button"
        className="nx-btn-ghost w-full"
        disabled={pending !== null}
        onClick={() => void restart()}
      >
        {pending === 'cancel' ? 'Restarting…' : 'Start again'}
      </button>
    </div>
  );
}
