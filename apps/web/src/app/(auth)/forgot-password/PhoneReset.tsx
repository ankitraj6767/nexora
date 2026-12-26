'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { AuthForm } from '../AuthForm';
import { requestPhonePasswordReset, resetPasswordByPhone } from '../actions';

/**
 * Reset by text message — `POST /auth/password/forgot/phone`, then `POST /auth/password/reset/phone`.
 *
 * The recovery path for an account whose recovery channel is its phone (a phone-first account has no email). The
 * server answers `202` whether or not the number is on an account, so the second step is worded conditionally.
 * The number is held in state and posted again with the code, which is bound to it.
 */
export function PhoneReset() {
  const t = useT();
  const unconfirmed =
    'We could not confirm the reset request. Check your messages before requesting a fresh reset.';
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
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

  const send = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (lock.current || retired.current) return;
    lock.current = true;
    setError(null);
    const requested = sentTo ?? phone;
    const path = window.location.pathname;
    const current = () => mounted.current && window.location.pathname === path;
    const retire = (message: string) => {
      retired.current = true;
      if (current()) {
        setReview(true);
        setError(message);
      }
    };
    startTransition(async () => {
      try {
        const result = await requestPhonePasswordReset(requested);
        if (!current()) return;
        if (result.code === 'RECOVERY_REVIEW') {
          retire(result.error ?? unconfirmed);
          return;
        }
        if (!result.ok) {
          setError(result.error ?? t('auth.phoneReset.sendError'));
          return;
        }
        if (!result.phone || result.phone !== requested.replace(/[\s\-().]/g, '')) {
          retire(unconfirmed);
          return;
        }
        setSentTo(result.phone);
      } catch {
        retire(unconfirmed);
      } finally {
        lock.current = false;
      }
    });
  };

  if (!open) {
    return (
      <button type="button" className="nx-btn-secondary w-full" onClick={() => setOpen(true)}>
        {t('auth.phoneReset.open')}
      </button>
    );
  }

  return (
    <section aria-labelledby="phone-reset-heading" className="space-y-16">
      <h2 id="phone-reset-heading" className="text-base font-semibold text-text">
        {t('auth.phoneReset.title')}
      </h2>
      {error ? (
        <div
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {error}
        </div>
      ) : null}

      {review ? (
        <div className="flex flex-col gap-8">
          <a className="nx-btn-primary w-full" href="/login">
            {t('auth.backToSignIn')}
          </a>
          <a className="nx-btn-secondary w-full" href="/forgot-password">
            {t('auth.resetPassword.requestNew')}
          </a>
        </div>
      ) : sentTo === null ? (
        <form onSubmit={send} className="space-y-16" noValidate>
          <div>
            <label className="nx-label" htmlFor="reset-phone">
              {t('auth.phoneRegister.number')}
            </label>
            <input
              id="reset-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="+91 98765 43210"
              className="nx-input"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              aria-describedby="reset-phone-help"
              autoFocus
              required
            />
            <p id="reset-phone-help" className="mt-4 text-xs text-text-muted">
              {t('auth.phoneReset.numberHelp')}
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
      ) : (
        <>
          <div
            role="status"
            className="rounded-md border border-border bg-surface-sunken px-12 py-8 text-sm text-text"
          >
            {t('auth.phoneReset.sent')}
          </div>
          <AuthForm
            action={resetPasswordByPhone}
            submitLabel={t('auth.phoneReset.submit')}
            pendingLabel={t('auth.phoneReset.saving')}
          >
            <input type="hidden" name="phone" value={sentTo} />
            <div>
              <label className="nx-label" htmlFor="reset-code">
                {t('auth.phoneRegister.code')}
              </label>
              <input
                id="reset-code"
                name="code"
                type="text"
                className="nx-input text-center text-lg tracking-[0.2em]"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                autoFocus
                required
              />
            </div>
            <div>
              <label className="nx-label" htmlFor="reset-password">
                {t('auth.newPassword')}
              </label>
              <input
                id="reset-password"
                name="password"
                type="password"
                className="nx-input"
                autoComplete="new-password"
                minLength={12}
                aria-describedby="reset-password-help"
                required
              />
              <p id="reset-password-help" className="mt-4 text-xs text-text-muted">
                {t('auth.passwordHelp')}
              </p>
            </div>
            <div>
              <label className="nx-label" htmlFor="reset-confirm">
                {t('auth.phoneReset.confirm')}
              </label>
              <input
                id="reset-confirm"
                name="confirm"
                type="password"
                className="nx-input"
                autoComplete="new-password"
                required
              />
            </div>
          </AuthForm>
          <div className="flex flex-wrap justify-between gap-8">
            <button
              type="button"
              className="nx-btn-ghost"
              onClick={() => {
                setSentTo(null);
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
        </>
      )}
    </section>
  );
}
