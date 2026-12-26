'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { AuthForm } from '../../AuthForm';
import { startPhoneRegistration, verifyPhoneRegistration } from '../../actions';
import { BrowserTimezone } from '../BrowserTimezone';
import {
  confirmedPhoneRegistrationPending,
  registrationPhone,
} from '../../phone-registration-receipts';

interface CountryOption {
  value: string;
  label: string;
}

/**
 * Phone-first sign-up in two steps on one screen: the number, then the texted code together with the profile
 * fields. The server creates the account only when the code is redeemed, so nothing is asked for twice and
 * nothing is stored before then; the number stays in this component's state and is posted again with the code.
 */
export function PhoneRegister({
  countries,
  guessedCountry,
}: {
  countries: CountryOption[];
  guessedCountry?: string;
}) {
  const t = useT();
  const [phone, setPhone] = useState('');
  // A single acknowledged native challenge binds the number and masked hint.
  const [challenge, setChallenge] = useState<{ phone: string; hint: string } | null>(null);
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
    'We could not confirm the registration request. Check your text messages before requesting a fresh code.';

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
        setReview(true);
        setError(message);
      }
    };
    startTransition(async () => {
      try {
        const result = await startPhoneRegistration(requested);
        if (!current()) return;
        if (result.code === 'PHONE_REGISTRATION_REVIEW') {
          retire(result.error ?? unclear);
          return;
        }
        if (!result.ok) {
          setError(result.error ?? t('auth.phoneRegister.sendError'));
          return;
        }
        const receipt =
          number && result.phone === number
            ? confirmedPhoneRegistrationPending(
                {
                  channel: 'SMS',
                  destinationHint: result.destinationHint,
                  validForSeconds: result.validForSeconds,
                },
                number,
              )
            : null;
        if (!receipt || !number) {
          retire(unclear);
          return;
        }
        setChallenge({ phone: number, hint: receipt.destinationHint });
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
        <a href="/register/phone" className="nx-btn-secondary w-full">
          {t('auth.phoneRegister.title')}
        </a>
      </div>
    );
  if (challenge === null) {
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
            {t('auth.phoneRegister.numberHelp')}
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
      {/* Worded conditionally on purpose: the server answers identically for a number already in use. */}
      <div
        role="status"
        className="rounded-md border border-border bg-surface-sunken px-12 py-8 text-sm text-text"
      >
        {t('auth.phoneRegister.sent', { destination: challenge.hint })}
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
        action={verifyPhoneRegistration}
        submitLabel={t('auth.createSubmit')}
        pendingLabel={t('auth.creating')}
        interactionPending={pending}
        afterSubmit={
          <div className="flex flex-wrap justify-between gap-8">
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
            pattern="[0-9]{6}"
            maxLength={6}
            autoFocus
            required
          />
        </div>

        <div>
          <label className="nx-label" htmlFor="displayName">
            {t('auth.name')}
          </label>
          <input
            id="displayName"
            name="displayName"
            type="text"
            className="nx-input"
            autoComplete="name"
            maxLength={50}
            required
          />
        </div>

        <div>
          <label className="nx-label" htmlFor="handle">
            {t('auth.username')}
          </label>
          <input
            id="handle"
            name="handle"
            type="text"
            className="nx-input"
            autoComplete="username"
            pattern="[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]"
            maxLength={24}
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="handle-help"
            required
          />
          <p id="handle-help" className="mt-4 text-xs text-text-muted">
            {t('auth.usernameHelp')}
          </p>
        </div>

        <div>
          <label className="nx-label" htmlFor="password">
            {t('auth.phoneRegister.passwordOptional')}
          </label>
          <input
            id="password"
            name="password"
            type="password"
            className="nx-input"
            autoComplete="new-password"
            minLength={12}
            aria-describedby="password-help"
          />
          <p id="password-help" className="mt-4 text-xs text-text-muted">
            {t('auth.phoneRegister.passwordHelp')}
          </p>
        </div>

        <div>
          <label className="nx-label" htmlFor="countryCode">
            {t('auth.country')}
          </label>
          <select
            id="countryCode"
            name="countryCode"
            className="nx-input"
            defaultValue={guessedCountry ?? ''}
            aria-describedby="country-help"
            required
          >
            <option value="" disabled>
              {t('auth.chooseCountry')}
            </option>
            {countries.map((country) => (
              <option key={country.value} value={country.value}>
                {country.label}
              </option>
            ))}
          </select>
          <p id="country-help" className="mt-4 text-xs text-text-muted">
            {t('auth.countryHelp')}
          </p>
        </div>

        <div>
          <label className="nx-label" htmlFor="birthDate">
            {t('auth.birthDate')}
          </label>
          <input
            id="birthDate"
            name="birthDate"
            type="date"
            className="nx-input"
            aria-describedby="birth-help"
            required
          />
          <p id="birth-help" className="mt-4 text-xs text-text-muted">
            {t('auth.birthHelp')}
          </p>
        </div>
        <BrowserTimezone />
      </AuthForm>
    </div>
  );
}
