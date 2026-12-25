'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import {
  confirmEmailChange,
  requestEmailChange,
  type EmailConfirmResult,
  type EmailRequestResult,
} from './email-actions';
import { singleEmailAttempt, validEmailInput } from './email-receipts';
import { useStepUp, type Factors } from './useStepUp';
import { useT } from '@/i18n/client';

/** The acknowledged request binds a frozen address to its change id; only a confirmed response completes it. */
export function EmailPanel({ userId, factors }: { userId: string; factors: Factors }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<{
    changeId: string;
    target: string;
    notice: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [pending, startTransition] = useTransition();
  const dispatched = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);
  const { guard, prompt } = useStepUp(factors);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const target = draft.trim();
  const submittedCode = code.replace(/\s/g, '');

  const report = (result: EmailRequestResult | EmailConfirmResult, confirm: boolean) => {
    switch (result.code) {
      case 'EMAIL_OWNER_STALE':
        setError(t('security.email.ownerStale'));
        setLocked(true);
        break;
      case 'EMAIL_READ_UNAVAILABLE':
        setError(t('security.loadError'));
        break;
      case 'EMAIL_REQUEST_UNCONFIRMED':
        setError(t('security.email.requestUnconfirmed'));
        setLocked(true);
        break;
      case 'EMAIL_CONFIRM_UNCONFIRMED':
        setError(t('security.email.confirmUnconfirmed'));
        setLocked(true);
        break;
      default:
        setError(
          result.error ?? t(confirm ? 'security.codeDidNotWork' : 'security.email.startError'),
        );
    }
  };

  const currentOperation = (version: number) => () =>
    mounted.current && generation.current === version;

  const request = () => {
    if (dispatched.current || locked || challenge || !validEmailInput(target)) return;
    dispatched.current = true;
    const version = ++generation.current;
    const current = currentOperation(version);
    const run = singleEmailAttempt<EmailRequestResult>(
      () => requestEmailChange(userId, target),
      current,
      { ok: false, code: 'EMAIL_OWNER_STALE' },
    );
    setError(null);
    startTransition(async () => {
      try {
        const result = await guard(run);
        if (!current()) return;
        if (!result.ok) {
          report(result, false);
          return;
        }
        if (!result.changeId || !result.notice) {
          report({ ok: false, code: 'EMAIL_REQUEST_UNCONFIRMED' }, false);
          return;
        }
        setChallenge({ changeId: result.changeId, target, notice: result.notice });
      } catch {
        if (current()) report({ ok: false, code: 'EMAIL_REQUEST_UNCONFIRMED' }, false);
      } finally {
        dispatched.current = false;
      }
    });
  };

  const confirm = () => {
    if (
      dispatched.current ||
      locked ||
      !challenge ||
      submittedCode.length < 4 ||
      submittedCode.length > 12
    )
      return;
    dispatched.current = true;
    const version = ++generation.current;
    const current = currentOperation(version);
    const frozen = challenge;
    const run = singleEmailAttempt<EmailConfirmResult>(
      () => confirmEmailChange(userId, frozen.changeId, frozen.target, submittedCode),
      current,
      { ok: false, code: 'EMAIL_OWNER_STALE' },
    );
    setError(null);
    startTransition(async () => {
      try {
        const result = await guard(run);
        if (!current()) return;
        if (!result.ok) {
          report(result, true);
          return;
        }
        const ended = result.otherSessionsEnded;
        if (typeof ended !== 'number' || !Number.isSafeInteger(ended) || ended < 0) {
          report({ ok: false, code: 'EMAIL_CONFIRM_UNCONFIRMED' }, true);
          return;
        }
        setOpen(false);
        setChallenge(null);
        setCode('');
        setDraft('');
        setNotice(
          ended > 0
            ? t('security.email.changedEnded', { count: ended })
            : t('security.email.changed'),
        );
      } catch {
        if (current()) report({ ok: false, code: 'EMAIL_CONFIRM_UNCONFIRMED' }, true);
      } finally {
        dispatched.current = false;
      }
    });
  };

  return (
    <section aria-labelledby="email-heading" className="nx-card p-16">
      <h2 id="email-heading" className="text-base font-semibold">
        {t('security.email.heading')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('security.email.lead')}</p>
      {!open ? (
        <>
          {notice && (
            <p role="status" className="mt-12 text-sm text-text">
              {notice}
            </p>
          )}
          <button
            type="button"
            className="nx-btn-secondary mt-12"
            onClick={() => {
              setOpen(true);
              setNotice(null);
            }}
          >
            {t('security.email.change')}
          </button>
        </>
      ) : (
        <div className="mt-12 space-y-12">
          <div>
            <label htmlFor="new-email" className="nx-label">
              {t('security.email.newLabel')}
            </label>
            <input
              id="new-email"
              type="email"
              autoComplete="email"
              value={challenge?.target ?? draft}
              onChange={(event) => {
                if (!dispatched.current && !challenge && !locked)
                  setDraft(event.currentTarget.value);
              }}
              disabled={Boolean(challenge) || pending || locked}
              maxLength={320}
              className="nx-input"
            />
          </div>
          {challenge && (
            <>
              <p role="status" className="text-sm text-text">
                {challenge.notice}
              </p>
              <div>
                <label htmlFor="email-code" className="nx-label">
                  {t('security.email.codeLabel')}
                </label>
                <input
                  id="email-code"
                  value={code}
                  onChange={(event) => {
                    if (!dispatched.current && !locked) setCode(event.currentTarget.value);
                  }}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={12}
                  disabled={pending || locked}
                  className="nx-input"
                />
              </div>
            </>
          )}
          {prompt}
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          {locked ? (
            <a href="/settings/security" className="nx-focusable inline-block text-sm underline">
              {t('security.email.reload')}
            </a>
          ) : (
            <div className="flex gap-8">
              <button
                type="button"
                className="nx-btn-secondary"
                disabled={pending}
                onClick={() => {
                  if (dispatched.current) return;
                  generation.current++;
                  setOpen(false);
                  setChallenge(null);
                  setCode('');
                  setDraft('');
                  setError(null);
                  setNotice(null);
                }}
              >
                {t('common.cancel')}
              </button>
              {challenge ? (
                <button
                  type="button"
                  className="nx-btn-primary"
                  onClick={confirm}
                  disabled={pending || submittedCode.length < 4 || submittedCode.length > 12}
                >
                  <span aria-live="polite">
                    {pending ? t('security.confirming') : t('security.email.confirm')}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  className="nx-btn-primary"
                  onClick={request}
                  disabled={pending || !validEmailInput(target)}
                >
                  <span aria-live="polite">
                    {pending ? t('common.sending') : t('security.sendCode')}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
