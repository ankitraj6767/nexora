'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { ActionResult } from '../../actions';
import {
  confirmPhone,
  removePhone,
  requestPhone,
  type PhoneRequestResult,
  type PhoneConfirmResult,
} from './phone-actions';
import { singleEmailAttempt } from './email-receipts';
import {
  isPhoneMask,
  validPhoneChangeId,
  validPhoneInput,
  type ExpectedPhone,
} from './phone-receipts';
import { useStepUp, type Factors } from './useStepUp';
import { useT } from '@/i18n/client';

export interface PhoneStatus {
  available: boolean;
  /** Masked; a missing number may be null or omitted by the API. */
  number?: string | null;
  lastDigits?: string | null;
  /** What confirming a change asks for: the password (no second factor) or a step-up. */
  confirmWith: 'password' | 'step-up';
  allowedPrefixes: string[];
}

type Mode = 'idle' | 'add' | 'remove';
type PhoneNotice = { text: string; removal?: true };

/**
 * Add, change or remove the phone number used to sign in with a text message.
 *
 * Two steps, like the email change: a code goes to the number, then the code confirms it. An account without
 * a second factor confirms with its password; one with a factor steps up instead, and `useStepUp` handles
 * that prompt. The notice after the first step is the server's own words and is the same whether or not the
 * number is free.
 */
export function PhonePanel({
  userId,
  status,
  factors,
}: {
  userId: string;
  status: PhoneStatus;
  factors: Factors;
}) {
  const t = useT();
  const [mode, setMode] = useState<Mode>('idle');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<{
    changeId: string | null;
    target: string;
    password: string | undefined;
    expected: ExpectedPhone;
  } | null>(null);
  const sent = challenge !== null;
  const [notice, setNotice] = useState<PhoneNotice | null>(null);
  const [removedSnapshot, setRemovedSnapshot] = useState<PhoneStatus | null>(null);
  const [confirmedSnapshot, setConfirmedSnapshot] = useState<{
    source: PhoneStatus;
    href: string;
    maskedNumber: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [locked, setLocked] = useState(false);
  const dispatched = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { guard, prompt } = useStepUp(factors);

  // A successful removal is authoritative for the snapshot it replaced. Do not wait for the
  // refreshed props to stop showing it, or compare masked text to a newer account snapshot.
  // A confirmed save can also bridge this one stale prop without shadowing a newer server read.
  const confirmedMask =
    status === confirmedSnapshot?.source && confirmedSnapshot.href === window.location.href
      ? confirmedSnapshot.maskedNumber
      : null;
  const displayedNumber =
    status === removedSnapshot ? null : (confirmedMask ?? status.number ?? null);
  const visibleNotice = notice?.removal && displayedNumber !== null ? null : notice?.text;
  const needsPassword = status.confirmWith === 'password';
  const hint =
    status.allowedPrefixes.length > 0
      ? t('security.phone.hintPrefixes', { prefixes: status.allowedPrefixes.join(', ') })
      : t('security.phone.hintDefault');

  const reset = () => {
    generation.current++;
    setMode('idle');
    setPhone('');
    setPassword('');
    setCode('');
    setChallenge(null);
    setError(null);
  };

  const report = (result: ActionResult, fallback: string) => {
    switch (result.code) {
      case 'PHONE_OWNER_STALE':
        setError(t('security.phone.ownerStale'));
        setLocked(true);
        break;
      case 'PHONE_READ_UNAVAILABLE':
        setError(t('security.loadError'));
        break;
      case 'PHONE_REQUEST_UNCONFIRMED':
        setError(t('security.phone.requestUnconfirmed'));
        setLocked(true);
        break;
      case 'PHONE_CONFIRM_UNCONFIRMED':
        setError(t('security.phone.confirmUnconfirmed'));
        setLocked(true);
        break;
      case 'PHONE_REMOVE_UNCONFIRMED':
        setError(t('security.phone.removeUnconfirmed'));
        setLocked(true);
        break;
      default:
        setError(result.error ?? fallback);
    }
  };

  const begin = <R extends ActionResult>(
    action: () => Promise<R>,
    uncertain: string,
    fallback: string,
    settle: (result: R, origin: string) => void,
  ) => {
    if (dispatched.current || locked) return;
    dispatched.current = true;
    const origin = window.location.href;
    const version = ++generation.current;
    const current = () =>
      mounted.current && generation.current === version && window.location.href === origin;
    const run = singleEmailAttempt(action, current, { ok: false, code: 'PHONE_OWNER_STALE' } as R);
    setError(null);
    startTransition(async () => {
      try {
        const result = await guard(run);
        if (!current()) {
          if (mounted.current && generation.current === version)
            report({ ok: false, code: uncertain }, fallback);
          return;
        }
        if (!result.ok) {
          report(result, fallback);
          return;
        }
        settle(result, origin);
      } catch {
        if (mounted.current && generation.current === version)
          report({ ok: false, code: uncertain }, fallback);
      } finally {
        dispatched.current = false;
      }
    });
  };

  const expected: ExpectedPhone = {
    number: displayedNumber ?? null,
    confirmWith: status.confirmWith,
  };
  const target = phone.trim();
  const passwordFor = needsPassword ? password : undefined;
  const verificationCode = code.replace(/\s/g, '');

  const send = () => {
    if (sent || !validPhoneInput(target) || (needsPassword && !password)) return;
    begin<PhoneRequestResult>(
      () => requestPhone(userId, expected, target, passwordFor),
      'PHONE_REQUEST_UNCONFIRMED',
      t('security.phone.sendError'),
      (result) => {
        if (!validPhoneChangeId(result.changeId, expected.number !== null) || !result.notice) {
          report({ ok: false, code: 'PHONE_REQUEST_UNCONFIRMED' }, t('security.phone.sendError'));
          return;
        }
        setChallenge({ changeId: result.changeId, expected, target, password: passwordFor });
        setNotice({ text: result.notice });
      },
    );
  };

  const confirm = () => {
    if (!challenge || !/^\d{6}$/.test(verificationCode)) return;
    const frozen = challenge;
    begin<PhoneConfirmResult>(
      () =>
        confirmPhone(
          userId,
          frozen.expected,
          frozen.changeId,
          frozen.target,
          verificationCode,
          frozen.password,
        ),
      'PHONE_CONFIRM_UNCONFIRMED',
      t('security.codeDidNotWork'),
      (result, origin) => {
        const ended = result.otherSessionsEnded;
        if (typeof ended !== 'number' || !Number.isSafeInteger(ended) || ended < 0) {
          report({ ok: false, code: 'PHONE_CONFIRM_UNCONFIRMED' }, t('security.codeDidNotWork'));
          return;
        }
        setRemovedSnapshot(null);
        setConfirmedSnapshot(
          isPhoneMask(result.maskedNumber)
            ? { source: status, href: origin, maskedNumber: result.maskedNumber }
            : null,
        );
        reset();
        setNotice({
          text:
            ended > 0
              ? t('security.phone.savedEnded', { count: ended })
              : t('security.phone.saved'),
        });
      },
    );
  };

  const remove = () => {
    if (expected.number === null || (needsPassword && !password)) return;
    begin<ActionResult>(
      () => removePhone(userId, expected, passwordFor),
      'PHONE_REMOVE_UNCONFIRMED',
      t('security.phone.removeError'),
      () => {
        setConfirmedSnapshot(null);
        setRemovedSnapshot(status);
        reset();
        setNotice({ text: t('security.phone.removed'), removal: true });
      },
    );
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
        value={challenge?.password ?? password}
        onChange={(event) => {
          if (!dispatched.current && !sent && !locked) setPassword(event.target.value);
        }}
        disabled={sent || pending || locked}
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
      {displayedNumber ? (
        <p className="mt-8 text-sm text-text">
          <span className="sr-only">{t('security.phone.currentNumber')}</span>
          <span data-testid="phone-number">{displayedNumber}</span>
        </p>
      ) : null}

      {mode === 'idle' ? (
        <>
          {visibleNotice ? (
            <p role="status" className="mt-12 text-sm text-text">
              {visibleNotice}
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
              {displayedNumber ? t('security.phone.change') : t('security.phone.add')}
            </button>
            {displayedNumber ? (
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
              {displayedNumber ? t('security.phone.newNumber') : t('auth.phoneRegister.number')}
            </label>
            <input
              id="phone-number"
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              placeholder="+91 98765 43210"
              value={challenge?.target ?? phone}
              onChange={(event) => {
                if (!dispatched.current && !sent && !locked) setPhone(event.target.value);
              }}
              disabled={sent || pending || locked}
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
              {visibleNotice ? (
                <p role="status" className="text-sm text-text">
                  {visibleNotice}
                </p>
              ) : null}
              <div>
                <label htmlFor="phone-code" className="nx-label">
                  {t('security.phone.codeLabel')}
                </label>
                <input
                  id="phone-code"
                  value={code}
                  onChange={(event) => {
                    if (!dispatched.current && !locked) setCode(event.target.value);
                  }}
                  disabled={pending || locked}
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
          {locked && (
            <a href="/settings/security" className="nx-focusable inline-block text-sm underline">
              {t('security.phone.reload')}
            </a>
          )}

          <div className="flex gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending || locked}
              onClick={() => {
                if (!dispatched.current && !locked) reset();
              }}
            >
              {t('common.cancel')}
            </button>
            {sent ? (
              <button
                type="button"
                className="nx-btn-primary"
                onClick={confirm}
                disabled={pending || locked || !/^\d{6}$/.test(verificationCode)}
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
                disabled={
                  pending || locked || !validPhoneInput(target) || (needsPassword && !password)
                }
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
            {t('security.phone.confirmRemove', {
              digits: displayedNumber ? (confirmedMask?.slice(-2) ?? status.lastDigits ?? '') : '',
            })}
          </p>
          {passwordField}
          {prompt}
          {errorLine}
          {locked && (
            <a href="/settings/security" className="nx-focusable inline-block text-sm underline">
              {t('security.phone.reload')}
            </a>
          )}
          <div className="flex gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending || locked}
              onClick={() => {
                if (!dispatched.current && !locked) reset();
              }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nx-btn-danger"
              onClick={remove}
              disabled={pending || locked || (needsPassword && !password)}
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
