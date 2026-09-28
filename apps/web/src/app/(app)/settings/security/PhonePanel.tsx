'use client';

import { useState, useTransition } from 'react';
import { confirmPhone, removePhone, requestPhone } from './security-actions';
import { useStepUp, type Factors } from './useStepUp';
import { useT } from '@/i18n/client';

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
  const t = useT();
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
      ? t('security.phone.hintPrefixes', { prefixes: status.allowedPrefixes.join(', ') })
      : t('security.phone.hintDefault');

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
        setError(result.error ?? t('security.phone.sendError'));
        return;
      }
      setSent(true);
      setChangeId(result.changeId ?? null);
      setNotice(result.notice ?? t('security.phone.sentDefault'));
    });
  };

  const confirm = () => {
    setError(null);
    startTransition(async () => {
      const result = await guard(() =>
        confirmPhone(changeId, phone, code, needsPassword ? password : undefined),
      );
      if (!result.ok) {
        setError(result.error ?? t('security.codeDidNotWork'));
        return;
      }
      const ended = result.otherSessionsEnded ?? 0;
      reset();
      setNotice(
        ended > 0 ? t('security.phone.savedEnded', { count: ended }) : t('security.phone.saved'),
      );
    });
  };

  const remove = () => {
    setError(null);
    startTransition(async () => {
      const result = await guard(() => removePhone(needsPassword ? password : undefined));
      if (!result.ok) {
        setError(result.error ?? t('security.phone.removeError'));
        return;
      }
      reset();
      setNotice(t('security.phone.removed'));
    });
  };

  if (!status.available) {
    return (
      <section aria-labelledby="phone-heading" className="nx-card p-16">
        <h2 id="phone-heading" className="text-base font-semibold">
          {t('auth.phoneRegister.number')}
        </h2>
        <p className="mt-4 text-xs text-text-muted">{t('security.phone.unavailable')}</p>
      </section>
    );
  }

  const passwordField = needsPassword ? (
    <div>
      <label htmlFor="phone-password" className="nx-label">
        {t('security.currentPassword')}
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
        {t('auth.phoneRegister.number')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('security.phone.lead')}</p>
      {status.number ? (
        <p className="mt-8 text-sm text-text">
          <span className="sr-only">{t('security.phone.currentNumber')}</span>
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
              {status.number ? t('security.phone.change') : t('security.phone.add')}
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
                {t('common.remove')}
              </button>
            ) : null}
          </div>
        </>
      ) : null}

      {mode === 'add' ? (
        <div className="mt-12 space-y-12">
          <div>
            <label htmlFor="phone-number" className="nx-label">
              {status.number ? t('security.phone.newNumber') : t('auth.phoneRegister.number')}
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
              {hint} {t('security.phone.rates')}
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
                  {t('security.phone.codeLabel')}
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
              {t('common.cancel')}
            </button>
            {sent ? (
              <button
                type="button"
                className="nx-btn-primary"
                onClick={confirm}
                disabled={pending || code.trim().length !== 6}
              >
                <span aria-live="polite">
                  {pending ? t('security.confirming') : t('security.phone.confirm')}
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="nx-btn-primary"
                onClick={send}
                disabled={pending || phone.trim().length < 8 || (needsPassword && !password)}
              >
                <span aria-live="polite">
                  {pending ? t('common.sending') : t('security.sendCode')}
                </span>
              </button>
            )}
          </div>
        </div>
      ) : null}

      {mode === 'remove' ? (
        <div className="mt-12 space-y-12">
          <p className="text-sm text-text">
            {t('security.phone.confirmRemove', { digits: status.lastDigits ?? '' })}
          </p>
          {passwordField}
          {prompt}
          {errorLine}
          <div className="flex gap-8">
            <button type="button" className="nx-btn-secondary" disabled={pending} onClick={reset}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nx-btn-danger"
              onClick={remove}
              disabled={pending || (needsPassword && !password)}
            >
              <span aria-live="polite">
                {pending ? t('security.phone.removing') : t('security.phone.removeNumber')}
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
