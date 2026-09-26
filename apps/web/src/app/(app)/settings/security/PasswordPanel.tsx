'use client';

import { useState, useTransition } from 'react';
import { changePassword } from './security-actions';

/**
 * Change password. Needs the current password, never a step-up: that is the server's rule, because a
 * password-only account has no factor to step up with and would otherwise be unable to change it.
 *
 * Not optimistic. The server ends every other session on success and reports how many, and the message
 * says so — a user responding to a suspected takeover needs to know the intruder was signed out.
 */
export function PasswordPanel() {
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
      setError('The two new passwords do not match.');
      return;
    }
    startTransition(async () => {
      const result = await changePassword(current, next);
      if (!result.ok) {
        setError(result.error ?? 'We could not change your password.');
        return;
      }
      reset();
      setOpen(false);
      const ended = result.otherSessionsEnded ?? 0;
      setDone(
        ended > 0
          ? `Password changed. ${ended} other ${ended === 1 ? 'device was' : 'devices were'} signed out.`
          : 'Password changed.',
      );
    });
  };

  return (
    <section aria-labelledby="password-heading" className="nx-card p-16">
      <h2 id="password-heading" className="text-base font-semibold">
        Password
      </h2>
      <p className="mt-4 text-xs text-text-muted">
        Changing it signs you out on every other device.
      </p>

      {done ? (
        <p role="status" className="mt-12 text-sm text-success">
          {done}
        </p>
      ) : null}

      {!open ? (
        <button type="button" className="nx-btn-secondary mt-12" onClick={() => setOpen(true)}>
          Change password
        </button>
      ) : (
        <form onSubmit={submit} className="mt-12 space-y-12" noValidate>
          <div>
            <label htmlFor="current-password" className="nx-label">
              Current password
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
              New password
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
              At least 12 characters. A short phrase works well.
            </p>
          </div>
          <div>
            <label htmlFor="confirm-password" className="nx-label">
              Confirm new password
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
              Cancel
            </button>
            <button
              type="submit"
              className="nx-btn-primary"
              disabled={pending || !current || !next || !confirm}
            >
              <span aria-live="polite">{pending ? 'Saving…' : 'Save new password'}</span>
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
