'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  beginTotp,
  confirmTotp,
  regenerateRecoveryCodes,
  removeTotp,
  type TotpEnrolment,
} from './security-actions';
import { RecoveryCodes } from './RecoveryCodes';
import { QrCode } from './QrCode';
import { useStepUp, type Factors } from './useStepUp';

/** Groups a base32 seed in fours, which is how every authenticator app's manual-entry screen shows it. */
function grouped(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

/**
 * The authenticator app (TOTP) and its recovery codes.
 *
 * <h2>Three ways in, one secret</h2>
 * A QR code for a desktop (scanned with the phone), an `otpauth://` link that opens the authenticator directly
 * when this page is read on the phone itself, and the setup key for typing in. The QR code is encoded locally
 * ({@link QrCode}); a third-party image service would receive the seed, which is the second factor itself.
 */
export function TotpPanel({
  enrolled,
  recoveryCodesRemaining,
  factors,
}: {
  enrolled: boolean;
  recoveryCodesRemaining: number;
  factors: Factors;
}) {
  const router = useRouter();
  const [enrolment, setEnrolment] = useState<TotpEnrolment | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { guard, prompt } = useStepUp(factors);

  const start = () => {
    setError(null);
    startTransition(async () => {
      const result = await beginTotp();
      if (!result.ok || !result.enrolment) {
        setError(result.error ?? 'We could not start setting up your authenticator app.');
        return;
      }
      setEnrolment(result.enrolment);
    });
  };

  const confirm = () => {
    setError(null);
    startTransition(async () => {
      const result = await confirmTotp(code);
      if (!result.ok || !result.codes) {
        setError(result.error ?? 'That code did not match.');
        return;
      }
      setEnrolment(null);
      setCode('');
      setCodes(result.codes);
    });
  };

  const regenerate = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await guard(() => regenerateRecoveryCodes());
      if (!result.ok || !result.codes) {
        setError(result.error ?? 'We could not create new recovery codes.');
        return;
      }
      setCodes(result.codes);
    });
  };

  const remove = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await guard(() => removeTotp());
      if (!result.ok) {
        setError(result.error ?? 'We could not turn off your authenticator app.');
        return;
      }
      setNotice('Authenticator app removed. Signing in now needs only your password.');
      router.refresh();
    });
  };

  return (
    <section aria-labelledby="totp-heading" className="nx-card p-16">
      <h2 id="totp-heading" className="text-base font-semibold">
        Authenticator app
      </h2>

      {codes ? (
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            setCodes(null);
            router.refresh();
          }}
        />
      ) : enrolled ? (
        <>
          <p className="mt-4 text-sm text-text">
            <span className="font-medium text-success">On.</span> Signing in asks for a code from
            your app.
          </p>
          <p className="mt-4 text-xs text-text-muted">
            {recoveryCodesRemaining === 0
              ? 'You have no unused recovery codes. Create new ones so a lost phone cannot lock you out.'
              : `${recoveryCodesRemaining} unused recovery ${recoveryCodesRemaining === 1 ? 'code' : 'codes'} left.`}
          </p>
          <div className="mt-12 flex flex-wrap gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              onClick={regenerate}
              disabled={pending}
            >
              New recovery codes
            </button>
            <button type="button" className="nx-btn-danger" onClick={remove} disabled={pending}>
              Turn off
            </button>
          </div>
          {prompt}
        </>
      ) : enrolment ? (
        <div className="mt-12 space-y-12">
          <ol className="list-decimal space-y-8 pl-20 text-sm text-text">
            <li>
              Open your authenticator app, add an account and scan this code.
              <div className="mt-8 inline-block rounded-md border border-border bg-white p-8">
                <QrCode
                  value={enrolment.provisioningUri}
                  label={`QR code to add ${enrolment.issuer} to your authenticator app`}
                />
              </div>
              <p className="mt-8">
                On this device instead?{' '}
                <a
                  href={enrolment.provisioningUri}
                  className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
                >
                  Open in authenticator app
                </a>
                , or enter this key:
              </p>
              <code
                aria-label="Setup key"
                className="mt-4 block select-all break-all rounded-md bg-surface-sunken p-8 font-mono text-sm"
              >
                {grouped(enrolment.secret)}
              </code>
            </li>
            <li>Enter the six-digit code the app shows.</li>
          </ol>
          <div className="flex items-end gap-8">
            <div className="min-w-0 flex-1">
              <label htmlFor="totp-code" className="nx-label">
                Code from your app
              </label>
              <input
                id="totp-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={8}
                className="nx-input"
              />
            </div>
            <button
              type="button"
              className="nx-btn-primary"
              onClick={confirm}
              disabled={pending || code.replace(/\s/g, '').length < 6}
            >
              <span aria-live="polite">{pending ? 'Checking…' : 'Turn on'}</span>
            </button>
          </div>
          <button
            type="button"
            className="nx-btn-ghost"
            onClick={() => {
              setEnrolment(null);
              setCode('');
              setError(null);
            }}
            disabled={pending}
          >
            Cancel
          </button>
        </div>
      ) : (
        <>
          <p className="mt-4 text-xs text-text-muted">
            Off. Add a code from an app like Google Authenticator, 1Password or Authy, so a stolen
            password is not enough to get into your account.
          </p>
          <button type="button" className="nx-btn-primary mt-12" onClick={start} disabled={pending}>
            <span aria-live="polite">{pending ? 'Starting…' : 'Set up authenticator app'}</span>
          </button>
        </>
      )}

      {notice ? (
        <p role="status" className="mt-12 text-sm text-text">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-12 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
