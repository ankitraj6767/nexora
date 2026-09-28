'use client';

import { useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { AuthForm } from '../../AuthForm';
import { requestPhoneSignIn, verifyPhoneSignIn } from '../../actions';

/**
 * Two steps on one screen: the number, then the texted code. The number stays in this component's state and
 * is posted again with the code, so nothing about the attempt is stored in a cookie before it succeeds.
 */
export function PhoneSignIn({ hint }: { hint: string }) {
  const t = useT();
  const [phone, setPhone] = useState('');
  const [sent, setSent] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const send = (event?: React.FormEvent) => {
    event?.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await requestPhoneSignIn(phone);
      if (!result.ok) {
        setError(result.error ?? t('auth.phoneLogin.sendError'));
        return;
      }
      setSent(true);
      setNotice(result.notice ?? null);
    });
  };

  if (!sent) {
    return (
      <form onSubmit={send} className="space-y-16" noValidate>
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
          >
            {error}
          </div>
        ) : null}
        <div>
          <label className="nx-label" htmlFor="phone">
            {t('auth.phoneRegister.number')}
          </label>
          <input
            id="phone"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="+91 98765 43210"
            className="nx-input"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            aria-describedby="phone-help"
            autoFocus
            required
          />
          <p id="phone-help" className="mt-4 text-xs text-text-muted">
            {t('auth.phoneLogin.numberHelp', { hint })}
          </p>
        </div>
        <button
          type="submit"
          className="nx-btn-primary w-full"
          disabled={pending || phone.trim().length < 8}
        >
          <span aria-live="polite">
            {pending ? t('common.sending') : t('auth.phoneRegister.sendCode')}
          </span>
        </button>
      </form>
    );
  }

  return (
    <div className="space-y-16">
      {notice ? (
        <div
          role="status"
          className="rounded-md border border-border bg-surface-sunken px-12 py-8 text-sm text-text"
        >
          {notice}
        </div>
      ) : null}
      <AuthForm
        action={verifyPhoneSignIn}
        submitLabel={t('auth.signInSubmit')}
        pendingLabel={t('auth.checking')}
      >
        <input type="hidden" name="phone" value={phone} />
        <div>
          <label className="nx-label" htmlFor="code">
            {t('auth.phoneRegister.code')}
          </label>
          <input
            id="code"
            name="code"
            type="text"
            className="nx-input text-center text-lg tracking-[0.2em]"
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={6}
            autoFocus
            required
          />
        </div>
      </AuthForm>
      <div className="flex justify-between gap-8">
        <button
          type="button"
          className="nx-btn-ghost"
          onClick={() => {
            setSent(false);
            setNotice(null);
          }}
        >
          {t('auth.phoneRegister.differentNumber')}
        </button>
        <button type="button" className="nx-btn-ghost" onClick={() => send()} disabled={pending}>
          <span aria-live="polite">
            {pending ? t('common.sending') : t('auth.phoneRegister.resend')}
          </span>
        </button>
      </div>
    </div>
  );
}
