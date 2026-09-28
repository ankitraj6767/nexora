'use client';

import { useState, useTransition } from 'react';
import { changePassword } from './security-actions';
import { useT } from '@/i18n/client';

/**
 * Change password. Needs the current password, never a step-up: that is the server's rule, because a
 * password-only account has no factor to step up with and would otherwise be unable to change it.
 *
 * Not optimistic. The server ends every other session on success and reports how many, and the message
 * says so — a user responding to a suspected takeover needs to know the intruder was signed out.
 */
export function PasswordPanel() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const reset = () => {
    setCurrent('');
    setNext('');
    setConfirm('');
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setDone(null);
    if (next !== confirm) {
      setError(t('security.password.mismatch'));
      return;
    }
    startTransition(async () => {
      const result = await changePassword(current, next);
      if (!result.ok) {
        setError(result.error ?? t('security.password.error'));
        return;
      }
      reset();
      setOpen(false);
      const ended = result.otherSessionsEnded ?? 0;
      setDone(
        ended > 0
          ? t('security.password.changedEnded', { count: ended })
          : t('security.password.changed'),
      );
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

      {!open ? (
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
