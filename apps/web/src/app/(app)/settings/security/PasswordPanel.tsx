'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { changePassword } from './security-actions';
import { useT } from '@/i18n/client';

/**
 * Change password. Needs the current password, never a step-up: that is the server's rule, because a
 * password-only account has no factor to step up with and would otherwise be unable to change it.
 *
 * Not optimistic. The server ends every other session on success and reports how many, and the message
 * says so — a user responding to a suspected takeover needs to know the intruder was signed out.
 */
export function PasswordPanel({ userId, binding }: { userId: string; binding: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const retired = useRef(false);
  const active = useRef<{ href: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current = null;
    };
  }, [userId, binding]);

  const reset = () => {
    setCurrent('');
    setNext('');
    setConfirm('');
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!mounted.current || active.current || retired.current) return;
    setError(null);
    setDone(null);
    if (next !== confirm) {
      setError(t('security.password.mismatch'));
      return;
    }
    if (!current || !next) return;
    const attempt = { href: window.location.href };
    const oldPassword = current;
    const newPassword = next;
    active.current = attempt;
    const isCurrent = () =>
      mounted.current && active.current === attempt && window.location.href === attempt.href;
    const uncertain = () => {
      retired.current = true;
      reset();
      setUnconfirmed(true);
      setOpen(false);
    };
    startTransition(async () => {
      try {
        const result = await changePassword(userId, binding, oldPassword, newPassword);
        if (!isCurrent()) return;
        if (!result.ok) {
          if (
            result.code &&
            [
              'INVALID_CREDENTIALS',
              'VALIDATION_FAILED',
              'PASSWORD_REUSED',
              'PASSWORD_BREACHED',
            ].includes(result.code)
          ) {
            setError(result.error ?? t('security.password.error'));
          } else {
            uncertain();
          }
          return;
        }
        const ended = result.otherSessionsEnded;
        if (
          typeof ended !== 'number' ||
          !Number.isInteger(ended) ||
          ended < 0 ||
          ended > 2_147_483_647
        ) {
          uncertain();
          return;
        }
        reset();
        setOpen(false);
        setDone(
          ended > 0
            ? t('security.password.changedEnded', { count: ended })
            : t('security.password.changed'),
        );
      } catch {
        if (isCurrent()) uncertain();
      } finally {
        if (active.current === attempt) active.current = null;
      }
    });
  };

  return (
    <section aria-labelledby="password-heading" className="nx-card p-16">
      <h2 id="password-heading" className="text-base font-semibold">
        {t('auth.password')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('security.password.lead')}</p>

      {done ? (
        <p role="status" className="mt-12 text-sm text-success">
          {done}
        </p>
      ) : null}

      {unconfirmed ? (
        <div role="alert" className="mt-12 space-y-8 text-sm text-danger">
          <p>{t('security.password.unconfirmed')}</p>
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            {t('security.totp.reloadSettings')}
          </button>
        </div>
      ) : !open ? (
        <button type="button" className="nx-btn-secondary mt-12" onClick={() => setOpen(true)}>
          {t('security.password.change')}
        </button>
      ) : (
        <form onSubmit={submit} className="mt-12 space-y-12" noValidate>
          <div>
            <label htmlFor="current-password" className="nx-label">
              {t('security.currentPassword')}
            </label>
            <input
              id="current-password"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
              className="nx-input"
              disabled={pending}
              required
            />
          </div>
          <div>
            <label htmlFor="new-password" className="nx-label">
              {t('auth.newPassword')}
            </label>
            <input
              id="new-password"
              type="password"
              autoComplete="new-password"
              minLength={12}
              value={next}
              onChange={(event) => setNext(event.target.value)}
              className="nx-input"
              aria-describedby="new-password-hint"
              disabled={pending}
              required
            />
            <p id="new-password-hint" className="mt-4 text-xs text-text-muted">
              {t('security.password.hint')}
            </p>
          </div>
          <div>
            <label htmlFor="confirm-password" className="nx-label">
              {t('auth.phoneReset.confirm')}
            </label>
            <input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              className="nx-input"
              disabled={pending}
              required
            />
          </div>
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
                reset();
                setError(null);
                setOpen(false);
              }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="nx-btn-primary"
              disabled={pending || !current || !next || !confirm}
            >
              <span aria-live="polite">
                {pending ? t('common.saving') : t('security.password.save')}
              </span>
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
