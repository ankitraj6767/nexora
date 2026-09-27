'use client';

import { useState, useTransition } from 'react';
import { confirmPhone, removePhone, requestPhone } from './security-actions';
import { useStepUp, type Factors } from './useStepUp';

export interface PhoneStatus {
  available: boolean;
  /** Masked, e.g. `+91••••••3210`, or null. */
  number: string | null;
  lastDigits: string | null;
  /** What confirming a change asks for: the password (no second factor) or a step-up. */
  confirmWith: 'password' | 'step-up';
  allowedPrefixes: string[];
}

type Mode = 'idle' | 'add' | 'remove';

/**
 * Add, change or remove the phone number used to sign in with a text message.
 *
 * Two steps, like the email change: a code goes to the number, then the code confirms it. An account without
 * a second factor confirms with its password; one with a factor steps up instead, and `useStepUp` handles
 * that prompt. The notice after the first step is the server's own words and is the same whether or not the
 * number is free.
 */
export function PhonePanel({ status, factors }: { status: PhoneStatus; factors: Factors }) {
  const [mode, setMode] = useState<Mode>('idle');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [changeId, setChangeId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { guard, prompt } = useStepUp(factors);

  const needsPassword = status.confirmWith === 'password';
  const hint =
    status.allowedPrefixes.length > 0
      ? `Include the country code (${status.allowedPrefixes.join(', ')}).`
      : 'Include the country code, like +91.';

  const reset = () => {
    setMode('idle');
    setPhone('');
    setPassword('');
    setCode('');
    setSent(false);
    setChangeId(null);
    setError(null);
  };

  const send = () => {
    setError(null);
    startTransition(async () => {
      const result = await guard(() => requestPhone(phone, needsPassword ? password : undefined));
      if (!result.ok) {
        setError(result.error ?? 'We could not send a code to that number.');
        return;
      }
      setSent(true);
      setChangeId(result.changeId ?? null);
      setNotice(result.notice ?? 'If that number can be used, a code is on its way to it.');
    });
  };

  const confirm = () => {
    setError(null);
    startTransition(async () => {
      const result = await guard(() =>
        confirmPhone(changeId, phone, code, needsPassword ? password : undefined),
      );
      if (!result.ok) {
        setError(result.error ?? 'That code did not work.');
        return;
      }
      const ended = result.otherSessionsEnded ?? 0;
      reset();
      setNotice(
        `Number saved. You can now sign in with a text message.${
          ended > 0
            ? ` ${ended} other ${ended === 1 ? 'device was' : 'devices were'} signed out.`
            : ''
        }`,
      );
    });
  };

  const remove = () => {
    setError(null);
    startTransition(async () => {
      const result = await guard(() => removePhone(needsPassword ? password : undefined));
      if (!result.ok) {
        setError(result.error ?? 'We could not remove your number.');
        return;
      }
      reset();
      setNotice('Number removed. It can no longer be used to sign in.');
    });
  };

  if (!status.available) {
    return (
      <section aria-labelledby="phone-heading" className="nx-card p-16">
        <h2 id="phone-heading" className="text-base font-semibold">
          Phone number
        </h2>
        <p className="mt-4 text-xs text-text-muted">
          Text messages are not enabled on this server, so a phone number cannot be added.
        </p>
      </section>
    );
  }

  const passwordField = needsPassword ? (
    <div>
      <label htmlFor="phone-password" className="nx-label">
        Current password
      </label>
      <input
        id="phone-password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        disabled={sent}
        className="nx-input"
      />
    </div>
  ) : null;

  const errorLine = error ? (
    <p role="alert" className="text-sm text-danger">
      {error}
    </p>
  ) : null;

  return (
    <section aria-labelledby="phone-heading" className="nx-card p-16">
      <h2 id="phone-heading" className="text-base font-semibold">
        Phone number
      </h2>
      <p className="mt-4 text-xs text-text-muted">
        Lets you sign in with a code sent by text message. If you have an authenticator app or a
        passkey, you will still be asked for it.
      </p>
      {status.number ? (
        <p className="mt-8 text-sm text-text">
          <span className="sr-only">Current number: </span>
          <span data-testid="phone-number">{status.number}</span>
        </p>
      ) : null}

      {mode === 'idle' ? (
        <>
          {notice ? (
            <p role="status" className="mt-12 text-sm text-text">
              {notice}
            </p>
          ) : null}
          <div className="mt-12 flex flex-wrap gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              onClick={() => {
                setMode('add');
                setNotice(null);
              }}
            >
              {status.number ? 'Change number' : 'Add a phone number'}
            </button>
            {status.number ? (
              <button
                type="button"
                className="nx-btn-ghost"
                onClick={() => {
                  setMode('remove');
                  setNotice(null);
                }}
              >
                Remove
              </button>
            ) : null}
          </div>
        </>
      ) : null}

      {mode === 'add' ? (
        <div className="mt-12 space-y-12">
          <div>
            <label htmlFor="phone-number" className="nx-label">
              {status.number ? 'New phone number' : 'Phone number'}
            </label>
            <input
              id="phone-number"
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              placeholder="+91 98765 43210"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              disabled={sent}
              aria-describedby="phone-hint"
              className="nx-input"
            />
            <p id="phone-hint" className="mt-4 text-xs text-text-subtle">
              {hint} Standard message rates may apply.
            </p>
          </div>
          {passwordField}

          {sent ? (
            <>
              {notice ? (
                <p role="status" className="text-sm text-text">
                  {notice}
                </p>
              ) : null}
              <div>
                <label htmlFor="phone-code" className="nx-label">
                  Code sent to the number
                </label>
                <input
                  id="phone-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  className="nx-input"
                />
              </div>
            </>
          ) : null}

          {prompt}
          {errorLine}

          <div className="flex gap-8">
            <button type="button" className="nx-btn-secondary" disabled={pending} onClick={reset}>
              Cancel
            </button>
            {sent ? (
              <button
                type="button"
                className="nx-btn-primary"
                onClick={confirm}
                disabled={pending || code.trim().length !== 6}
              >
                <span aria-live="polite">{pending ? 'Confirming…' : 'Confirm number'}</span>
              </button>
            ) : (
              <button
                type="button"
                className="nx-btn-primary"
                onClick={send}
                disabled={pending || phone.trim().length < 8 || (needsPassword && !password)}
              >
                <span aria-live="polite">{pending ? 'Sending…' : 'Send code'}</span>
              </button>
            )}
          </div>
        </div>
      ) : null}

      {mode === 'remove' ? (
        <div className="mt-12 space-y-12">
          <p className="text-sm text-text">
            Remove the number ending in {status.lastDigits}? You will no longer be able to sign in
            with a text message.
          </p>
          {passwordField}
          {prompt}
          {errorLine}
          <div className="flex gap-8">
            <button type="button" className="nx-btn-secondary" disabled={pending} onClick={reset}>
              Cancel
            </button>
            <button
              type="button"
              className="nx-btn-danger"
              onClick={remove}
              disabled={pending || (needsPassword && !password)}
            >
              <span aria-live="polite">{pending ? 'Removing…' : 'Remove number'}</span>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
