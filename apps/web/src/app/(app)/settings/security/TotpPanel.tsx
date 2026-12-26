'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { beginTotp, confirmTotp, regenerateRecoveryCodes, removeTotp } from './security-actions';
import type { TotpEnrolment } from './totp-receipt';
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
  userId,
  binding,
  enrolled,
  recoveryCodesRemaining,
  factors,
}: {
  userId: string;
  binding: string;
  enrolled: boolean;
  recoveryCodesRemaining: number;
  factors: Factors;
}) {
  const t = useT();
  const [enrolment, setEnrolment] = useState<TotpEnrolment | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const recoveryReceipt = useRef<{ href: string; codes: string[] } | null>(null);
  const [recoveryAcknowledged, setRecoveryAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { guard, prompt } = useStepUp(factors);
  const confirming = useRef(false);
  const mounted = useRef(true);
  const busy = useRef<RemovalReceipt | null>(null);
  const [changeUnconfirmed, setChangeUnconfirmed] = useState(false);
  const retired = useRef(false);
  const retire = () => {
    retired.current = true;
    setChangeUnconfirmed(true);
    setEnrolment(null);
    recoveryReceipt.current = null;
    setCodes(null);
    setCode('');
  };
  const begin = () => {
    if (
      !mounted.current ||
      busy.current ||
      retired.current ||
      changeUnconfirmed ||
      enrolmentUnconfirmed
    )
      return null;
    const receipt = { href: window.location.href };
    busy.current = receipt;
    return receipt;
  };
  const current = (receipt: RemovalReceipt) =>
    mounted.current && busy.current === receipt && window.location.href === receipt.href;
  const release = (receipt: RemovalReceipt) => {
    if (busy.current === receipt) busy.current = null;
  };
  const [enrolmentUnconfirmed, setEnrolmentUnconfirmed] = useState(false);
  const [removalReceipt, setRemovalReceipt] = useState<RemovalReceipt | null>(null);
  const activeRemoval = useRef<RemovalReceipt | null>(null);
  const requestedFreshPage = useRef<RemovalReceipt | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      busy.current = null;
      activeRemoval.current = null;
      recoveryReceipt.current = null;
    };
  }, [userId, binding]);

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
    const receipt = begin();
    if (!receipt) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await beginTotp(userId, binding);
        if (!current(receipt)) return;
        if (result.ok && result.enrolment) {
          confirming.current = false;
          setEnrolment(result.enrolment);
          return;
        }
        retire();
      } catch {
        // A response may be lost after the pending seed changed.
        if (current(receipt)) retire();
      } finally {
        release(receipt);
      }
    });
  };

  const confirm = () => {
    if (confirming.current || enrolmentUnconfirmed) return;
    const cleaned = code.replace(/\s/g, '');
    if (!/^\d{6,8}$/.test(cleaned)) {
      setError(t('security.totp.mismatch'));
      return;
    }
    const receipt = begin();
    if (!receipt) return;
    confirming.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await confirmTotp(userId, binding, cleaned);
        if (!current(receipt)) return;
        if (result.ok && result.codes) {
          setEnrolment(null);
          setCode('');
          recoveryReceipt.current = { href: receipt.href, codes: result.codes };
          setCodes(result.codes);
          return;
        }
        if (result.code === 'OTP_INVALID') {
          confirming.current = false;
          setError(result.error ?? t('security.totp.mismatch'));
          return;
        }
        setEnrolment(null);
        setCode('');
        setEnrolmentUnconfirmed(true);
      } catch {
        // The action response itself can be lost after the server committed the change.
        if (current(receipt)) {
          setEnrolment(null);
          setCode('');
          setEnrolmentUnconfirmed(true);
        }
      } finally {
        release(receipt);
      }
    });
  };

  const regenerate = () => {
    const receipt = begin();
    if (!receipt) return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await guard(() => regenerateRecoveryCodes(userId, binding));
        if (!current(receipt)) return;
        if (result.ok && result.codes) {
          recoveryReceipt.current = { href: receipt.href, codes: result.codes };
          setCodes(result.codes);
          return;
        }
        if (
          result.code &&
          ![
            'TOTP_MUTATION_UNCONFIRMED',
            'STEP_UP_PROOF_UNCONFIRMED',
            'STEP_UP_OWNER_STALE',
            'STEP_UP_READ_UNAVAILABLE',
          ].includes(result.code)
        ) {
          setError(result.error ?? t('security.totp.regenerateError'));
          return;
        }
        retire();
      } catch {
        if (current(receipt)) retire();
      } finally {
        release(receipt);
      }
    });
  };

  const remove = () => {
    if (activeRemoval.current) return;
    const receipt = begin();
    if (!receipt) return;
    activeRemoval.current = receipt;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      let accepted = false;
      try {
        const result = await guard(() => removeTotp(userId, binding));
        if (!current(receipt) || activeRemoval.current !== receipt) return;
        if (result.ok !== true) {
          if (
            [
              'TOTP_MUTATION_UNCONFIRMED',
              'STEP_UP_PROOF_UNCONFIRMED',
              'STEP_UP_OWNER_STALE',
              'STEP_UP_READ_UNAVAILABLE',
            ].includes(result.code ?? '')
          ) {
            retire();
          } else {
            setError(result.error ?? t('security.totp.removeError'));
          }
          return;
        }
        accepted = true;
        setNotice(t('security.totp.removed'));
        setRemovalReceipt(receipt);
      } catch {
        if (current(receipt)) retire();
      } finally {
        if (!accepted && activeRemoval.current === receipt) activeRemoval.current = null;
        release(receipt);
      }
    });
  };

  return (
    <section aria-labelledby="totp-heading" className="nx-card p-16">
      <h2 id="totp-heading" className="text-base font-semibold">
        {t('security.totp.heading')}
      </h2>

      {enrolmentUnconfirmed || changeUnconfirmed ? (
        <>
          <p role="alert" className="mt-12 text-sm text-danger">
            {t(
              enrolmentUnconfirmed
                ? 'security.totp.enrolmentUnconfirmed'
                : 'security.totp.changeUnconfirmed',
            )}
          </p>
          <button
            type="button"
            className="nx-btn-secondary mt-12"
            onClick={() => window.location.reload()}
          >
            {t('security.totp.reloadSettings')}
          </button>
        </>
      ) : recoveryAcknowledged ? (
        // The user acknowledged the one-time codes. Never present stale enrollment controls
        // or invent an unused count while the fresh authoritative document is pending.
        <button
          type="button"
          className="nx-btn-secondary mt-12"
          onClick={() => window.location.reload()}
        >
          {t('security.totp.reloadSettings')}
        </button>
      ) : codes ? (
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            const receipt = recoveryReceipt.current;
            if (
              !mounted.current ||
              receipt?.codes !== codes ||
              receipt.href !== window.location.href
            )
              return;
            recoveryReceipt.current = null;
            retired.current = true;
            setCodes(null);
            setRecoveryAcknowledged(true);
            try {
              window.location.reload();
            } catch {
              /* The explicit read-only reload remains available. */
            }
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
