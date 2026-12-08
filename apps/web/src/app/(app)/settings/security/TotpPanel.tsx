'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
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
import { useT } from '@/i18n/client';

type RemovalReceipt = { href: string };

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
  const t = useT();
  const router = useRouter();
  const [enrolment, setEnrolment] = useState<TotpEnrolment | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { guard, prompt } = useStepUp(factors);
  const confirming = useRef(false);
  const [enrolmentUnconfirmed, setEnrolmentUnconfirmed] = useState(false);
  const [removalReceipt, setRemovalReceipt] = useState<RemovalReceipt | null>(null);
  const activeRemoval = useRef<RemovalReceipt | null>(null);
  const requestedFreshPage = useRef<RemovalReceipt | null>(null);

  useEffect(
    () => () => {
      activeRemoval.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!removalReceipt || activeRemoval.current !== removalReceipt) return;
    if (!enrolled) {
      activeRemoval.current = null;
      return;
    }
    if (
      requestedFreshPage.current === removalReceipt ||
      window.location.href !== removalReceipt.href
    ) {
      return;
    }
    // A confirmed removal may leave the old Flight panel mounted. The authorized document,
    // not client state, must decide whether setup is available again.
    requestedFreshPage.current = removalReceipt;
    window.location.reload();
  }, [enrolled, removalReceipt]);

  const start = () => {
    setError(null);
    startTransition(async () => {
      const result = await beginTotp();
      if (!result.ok || !result.enrolment) {
        setError(result.error ?? t('security.totp.startError'));
        return;
      }
      confirming.current = false;
      setEnrolment(result.enrolment);
    });
  };

  const confirm = () => {
    if (confirming.current || enrolmentUnconfirmed) return;
    if (!/^\d{6,8}$/.test(code.replace(/\s/g, ''))) {
      setError(t('security.totp.mismatch'));
      return;
    }
    confirming.current = true;
    setError(null);
    startTransition(async () => {
      let allowRetry = false;
      try {
        const result = await confirmTotp(code);
        if (result.ok && result.codes) {
          setEnrolment(null);
          setCode('');
          setCodes(result.codes);
          return;
        }
        if (result.code === 'OTP_INVALID') {
          allowRetry = true;
          setError(result.error ?? t('security.totp.mismatch'));
          return;
        }
      } catch {
        // The action response itself can be lost after the server committed the change.
      } finally {
        if (allowRetry) confirming.current = false;
      }
      setEnrolment(null);
      setCode('');
      setEnrolmentUnconfirmed(true);
    });
  };

  const regenerate = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await guard(() => regenerateRecoveryCodes());
      if (!result.ok || !result.codes) {
        setError(result.error ?? t('security.totp.regenerateError'));
        return;
      }
      setCodes(result.codes);
    });
  };

  const remove = () => {
    if (activeRemoval.current) return;
    const receipt = { href: window.location.href };
    activeRemoval.current = receipt;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      let accepted = false;
      try {
        const result = await guard(() => removeTotp());
        if (activeRemoval.current !== receipt || window.location.href !== receipt.href) return;
        if (result.ok !== true) {
          setError(result.error ?? t('security.totp.removeError'));
          return;
        }
        accepted = true;
        setNotice(t('security.totp.removed'));
        setRemovalReceipt(receipt);
      } finally {
        if (!accepted && activeRemoval.current === receipt) activeRemoval.current = null;
      }
    });
  };

  return (
    <section aria-labelledby="totp-heading" className="nx-card p-16">
      <h2 id="totp-heading" className="text-base font-semibold">
        {t('security.totp.heading')}
      </h2>

      {enrolmentUnconfirmed ? (
        <>
          <p role="alert" className="mt-12 text-sm text-danger">
            {t('security.totp.enrolmentUnconfirmed')}
          </p>
          <button
            type="button"
            className="nx-btn-secondary mt-12"
            onClick={() => window.location.reload()}
          >
            {t('security.totp.reloadSettings')}
          </button>
        </>
      ) : codes ? (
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
            <span className="font-medium text-success">{t('security.totp.on')}</span>{' '}
            {t('security.totp.onBody')}
          </p>
          <p className="mt-4 text-xs text-text-muted">
            {recoveryCodesRemaining === 0
              ? t('security.totp.noCodes')
              : t('security.totp.codesLeft', { count: recoveryCodesRemaining })}
          </p>
          <div className="mt-12 flex flex-wrap gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              onClick={regenerate}
              disabled={pending}
            >
              {t('security.totp.newCodes')}
            </button>
            <button type="button" className="nx-btn-danger" onClick={remove} disabled={pending}>
              {t('security.totp.turnOff')}
            </button>
          </div>
          {prompt}
        </>
      ) : enrolment ? (
        <div className="mt-12 space-y-12">
          <ol className="list-decimal space-y-8 ps-20 text-sm text-text">
            <li>
              {t('security.totp.step1')}
              <div className="mt-8 inline-block rounded-md border border-border bg-white p-8">
                <QrCode
                  value={enrolment.provisioningUri}
                  label={t('security.totp.qrLabel', { issuer: enrolment.issuer })}
                />
              </div>
              <p className="mt-8">
                {t('security.totp.sameDevice')}{' '}
                <a
                  href={enrolment.provisioningUri}
                  className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
                >
                  {t('security.totp.openInApp')}
                </a>
                {t('security.totp.orEnterKey')}
              </p>
              <code
                aria-label={t('security.totp.setupKey')}
                className="mt-4 block select-all break-all rounded-md bg-surface-sunken p-8 font-mono text-sm"
              >
                {grouped(enrolment.secret)}
              </code>
            </li>
            <li>{t('security.totp.step2')}</li>
          </ol>
          <div className="flex items-end gap-8">
            <div className="min-w-0 flex-1">
              <label htmlFor="totp-code" className="nx-label">
                {t('security.totp.codeLabel')}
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
              <span aria-live="polite">
                {pending ? t('security.checking') : t('security.totp.turnOn')}
              </span>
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
            {t('common.cancel')}
          </button>
        </div>
      ) : (
        <>
          <p className="mt-4 text-xs text-text-muted">{t('security.totp.off')}</p>
          <button type="button" className="nx-btn-primary mt-12" onClick={start} disabled={pending}>
            <span aria-live="polite">
              {pending ? t('security.totp.starting') : t('security.totp.setUp')}
            </span>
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
