'use client';

import { useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { revokeOtherSessions, revokeSession, signOutHere } from '../security-actions';

/**
 * Sign out one device. Not optimistic: the row disappears when the server has revoked the session and the
 * page revalidates, so a failed revocation can never look like a successful one.
 */
export function SessionRowActions({ sessionId, current }: { sessionId: string; current: boolean }) {
  const t = useT();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (current) {
    return (
      <form action={signOutHere}>
        <button type="submit" className="nx-btn-ghost shrink-0">
          {t('security.sessions.signOut')}
        </button>
      </form>
    );
  }

  return (
    <span className="flex shrink-0 flex-col items-end">
      <button
        type="button"
        className="nx-btn-ghost text-danger"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await revokeSession(sessionId);
            if (!result.ok) {
              setError(result.error ?? t('security.sessions.revokeError'));
            }
          })
        }
      >
        <span aria-live="polite">
          {pending ? t('security.sessions.signingOut') : t('security.sessions.signOut')}
        </span>
      </button>
      {error ? (
        <span role="alert" className="text-2xs text-danger">
          {error}
        </span>
      ) : null}
    </span>
  );
}

export function RevokeOthersButton({ count }: { count: number }) {
  const t = useT();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <span className="flex items-center gap-8">
      {message ? (
        <span role="status" className="text-xs text-text-muted">
          {message}
        </span>
      ) : null}
      {count === 0 ? null : (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await revokeOtherSessions();
              setMessage(
                result.ok
                  ? t('security.sessions.signedOutOthers', {
                      count: result.sessionsEnded,
                    })
                  : (result.error ?? t('security.sessions.revokeOthersError')),
              );
            })
          }
        >
          <span aria-live="polite">
            {pending ? t('security.sessions.signingOut') : t('security.sessions.signOutOthers')}
          </span>
        </button>
      )}
    </span>
  );
}
