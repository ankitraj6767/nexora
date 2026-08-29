'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cancelDeletion, deactivateAccount, deleteAccount } from './account-actions';

/**
 * Deactivate, delete, and cancel a scheduled deletion.
 *
 * <h2>Nothing here is optimistic, and two of the three require typing</h2>
 * Deactivation and deletion both end the session, so a failure that had already been rendered as success
 * would leave somebody looking at a page claiming their account is gone while it is not. Deletion
 * additionally requires the current password — which is the server's rule, not a UI flourish — and this
 * form asks for it rather than pretending a confirm dialog is equivalent.
 *
 * Cancelling a deletion asks for nothing. That asymmetry is deliberate and matches the server: the worst
 * outcome of an unwanted cancellation is that an account survives.
 *
 * <h2>On success the user is sent to sign-in, not shown a message</h2>
 * The session is genuinely over. Rendering "deactivated" inside the authenticated shell would leave every
 * surrounding request 401ing behind a page that looks fine.
 */
export function DangerZone({ mode }: { mode: 'deactivate' | 'delete' | 'cancel-deletion' }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  if (mode === 'cancel-deletion') {
    return (
      <div className="mt-12">
        <button
          type="button"
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const result = await cancelDeletion();
              if (!result.ok) {
                setError(result.error ?? 'We could not cancel the deletion.');
              }
              // On success the page revalidates server-side and the banner disappears. No local state
              // to flip, which is what avoids the two disagreeing.
            })
          }
          disabled={isPending}
          className="nx-btn-primary"
        >
          <span aria-live="polite">{isPending ? 'Cancelling…' : 'Keep my account'}</span>
        </button>
        {error ? (
          <p role="alert" className="mt-8 text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  const isDelete = mode === 'delete';

  if (!open) {
    return (
      <div className="mt-12">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={isDelete ? 'nx-btn-danger' : 'nx-btn-secondary'}
        >
          {isDelete ? 'Delete account' : 'Deactivate account'}
        </button>
      </div>
    );
  }

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = isDelete
        ? await deleteAccount(password, reason)
        : await deactivateAccount(reason);

      if (result.ok) {
        // Confirmed by the server, and the session is now gone. Sign-in is the only honest destination.
        router.push('/login');
      } else {
        setError(result.error ?? 'That did not work.');
      }
    });
  }

  return (
    <div className="mt-12 space-y-12 border-t border-border pt-12">
      <p className="text-sm text-text">
        {isDelete
          ? 'This deactivates your account now and schedules permanent deletion. You can cancel during the grace period.'
          : 'This hides your profile and signs you out of every device. Signing back in reactivates it.'}
      </p>

      {isDelete ? (
        <div>
          <label htmlFor="danger-password" className="nx-label">
            Your password
          </label>
          <input
            id="danger-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            // Stops a password manager filling it as if this were a sign-in form, and stops the browser
            // offering to save whatever is typed here.
            autoComplete="current-password"
            className="nx-input"
          />
        </div>
      ) : null}

      <div>
        <label htmlFor="danger-reason" className="nx-label">
          Reason <span className="font-normal text-text-muted">(optional)</span>
        </label>
        <input
          id="danger-reason"
          type="text"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={500}
          className="nx-input"
        />
        <p className="mt-4 text-xs text-text-subtle">
          Recorded in our logs to help us improve. Not stored on your account.
        </p>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-8">
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setPassword('');
            setError(null);
          }}
          disabled={isPending}
          className="nx-btn-secondary"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={isPending || (isDelete && password === '')}
          className={isDelete ? 'nx-btn-danger' : 'nx-btn-secondary'}
        >
          <span aria-live="polite">
            {isPending
              ? isDelete
                ? 'Scheduling…'
                : 'Deactivating…'
              : isDelete
                ? 'Delete my account'
                : 'Deactivate'}
          </span>
        </button>
      </div>
    </div>
  );
}
