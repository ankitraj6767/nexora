'use client';

import { useState, useTransition } from 'react';
import { confirmEmailChange, requestEmailChange } from './security-actions';
import { useStepUp, type Factors } from './useStepUp';
import { useT } from '@/i18n/client';

/**
 * Change the email address. Two steps: request (a code goes to the new address, an alert to the current
 * one), then confirm with that code.
 *
 * The notice after the first step is the server's own text and is identical whether or not the address is
 * taken — showing anything else would let this form test whether an address has an account.
 */
export function EmailPanel({ factors }: { factors: Factors }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [changeId, setChangeId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { guard, prompt } = useStepUp(factors);

  const request = () => {
    setError(null);
    startTransition(async () => {
      const result = await guard(() => requestEmailChange(email));
      if (!result.ok || !result.changeId) {
        setError(result.error ?? t('security.email.startError'));
        return;
      }
      setChangeId(result.changeId);
      setNotice(result.notice ?? t('security.email.sentDefault'));
    });
  };

  const confirm = () => {
    if (!changeId) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await guard(() => confirmEmailChange(changeId, email, code));
      if (!result.ok) {
        setError(result.error ?? t('security.codeDidNotWork'));
        return;
      }
      const ended = result.otherSessionsEnded ?? 0;
      setOpen(false);
      setChangeId(null);
      setCode('');
      setEmail('');
      setNotice(
        ended > 0
          ? t('security.email.changedEnded', { count: ended })
          : t('security.email.changed'),
      );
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
          {notice ? (
            <p role="status" className="mt-12 text-sm text-text">
              {notice}
            </p>
          ) : null}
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
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={changeId !== null}
              className="nx-input"
            />
          </div>

          {changeId ? (
            <>
              {notice ? (
                <p role="status" className="text-sm text-text">
                  {notice}
                </p>
              ) : null}
              <div>
                <label htmlFor="email-code" className="nx-label">
                  {t('security.email.codeLabel')}
                </label>
                <input
                  id="email-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={12}
                  className="nx-input"
                />
              </div>
            </>
          ) : null}

          {prompt}

          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}

          <div className="flex gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending}
              onClick={() => {
                setOpen(false);
                setChangeId(null);
                setCode('');
                setError(null);
                setNotice(null);
              }}
            >
              {t('common.cancel')}
            </button>
            {changeId ? (
              <button
                type="button"
                className="nx-btn-primary"
                onClick={confirm}
                disabled={pending || code.trim().length < 4}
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
                disabled={pending || !email.includes('@')}
              >
                <span aria-live="polite">
                  {pending ? t('common.sending') : t('security.sendCode')}
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
