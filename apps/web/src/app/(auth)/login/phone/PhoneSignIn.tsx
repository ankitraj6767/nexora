'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { AuthForm } from '../../AuthForm';
import { requestPhoneSignIn, verifyPhoneSignIn } from '../../actions';
import { registrationPhone } from '../../phone-registration-receipts';
import { confirmedPhoneSignInRequest } from '../../phone-signin-receipts';

/**
 * Two steps on one screen: the number, then the texted code. The number stays in this component's state and
 * is posted again with the code, so nothing about the attempt is stored in a cookie before it succeeds.
 */
export function PhoneSignIn({ hint }: { hint: string }) {
  const t = useT();
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<{ phone: string; notice: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [review, setReview] = useState(false);
  const lock = useRef(false),
    retired = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const unclear =
    'We could not confirm the sign-in request. Check your text messages before requesting a fresh code.';

  const send = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (lock.current || retired.current) return;
    lock.current = true;
    setError(null);
    const requested = challenge?.phone ?? phone;
    const number = registrationPhone(requested);
    const path = window.location.pathname;
    const current = () => mounted.current && window.location.pathname === path;
    const retire = (message: string) => {
      retired.current = true;
      if (current()) {
        setError(message);
        setReview(true);
      }
    };
    startTransition(async () => {
      try {
        const result = await requestPhoneSignIn(requested);
        if (!current()) return;
        if (result.code === 'PHONE_SIGNIN_REVIEW') {
          retire(result.error ?? unclear);
          return;
        }
        if (!result.ok) {
          setError(result.error ?? t('auth.phoneLogin.sendError'));
          return;
        }
        const receipt = confirmedPhoneSignInRequest(result);
        if (!number || result.phone !== number || !receipt) {
          retire(unclear);
          return;
        }
        setChallenge({ phone: number, notice: receipt.notice });
      } catch {
        retire(unclear);
      } finally {
        lock.current = false;
      }
    });
  };

  if (review)
    return (
      <div role="alert" className="space-y-16">
        <p>{error ?? unclear}</p>
        <a href="/login" className="nx-btn-primary w-full">
          {t('auth.backToSignIn')}
        </a>
        <a href="/login/phone" className="nx-btn-secondary w-full">
          {t('auth.phoneSignIn')}
        </a>
      </div>
    );
  if (!challenge) {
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
            disabled={pending}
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
      <div
        role="status"
        className="rounded-md border border-border bg-surface-sunken px-12 py-8 text-sm text-text"
      >
        {challenge.notice}
      </div>
      {error ? (
        <div
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {error}
        </div>
      ) : null}
      <AuthForm
        action={verifyPhoneSignIn}
        submitLabel={t('auth.signInSubmit')}
        pendingLabel={t('auth.checking')}
        interactionPending={pending}
        afterSubmit={
          <div className="flex justify-between gap-8">
            <button
              type="button"
              className="nx-btn-ghost"
              onClick={() => {
                if (lock.current || retired.current) return;
                setChallenge(null);
                setError(null);
              }}
              disabled={pending}
            >
              {t('auth.phoneRegister.differentNumber')}
            </button>
            <button
              type="button"
              className="nx-btn-ghost"
              onClick={() => send()}
              disabled={pending}
            >
              <span aria-live="polite">
                {pending ? t('common.sending') : t('auth.phoneRegister.resend')}
              </span>
            </button>
          </div>
        }
      >
        <input type="hidden" name="phone" value={challenge.phone} />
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
    </div>
  );
}
