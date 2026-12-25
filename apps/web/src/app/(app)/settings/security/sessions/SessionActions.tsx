'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { revokeOtherSessions, revokeSession, signOutHere } from '../security-actions';

interface Owner {
  userId: string;
  binding: string;
}
function useDeviceAttempt() {
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const start = () => {
    if (!mounted.current || busy.current) return null;
    busy.current = true;
    const href = window.location.href;
    return () => mounted.current && window.location.href === href;
  };
  return { start };
}

/** A confirmed receipt may outlive a stale list; never allow the same rendered row to revoke twice. */
export function SessionRowActions({
  userId,
  binding,
  sessionId,
  current,
}: Owner & { sessionId: string; current: boolean }) {
  const t = useT();
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<'ready' | 'confirmed' | 'unconfirmed'>('ready');
  const attempt = useDeviceAttempt();
  const [error, setError] = useState<string | null>(null);
  if (current) {
    return (
      <form
        action={signOutHere.bind(null, userId, binding)}
        onSubmit={(event) => {
          if (!attempt.start()) event.preventDefault();
        }}
      >
        <button type="submit" className="nx-btn-ghost shrink-0">
          {t('security.sessions.signOut')}
        </button>
      </form>
    );
  }
  const revoke = () => {
    const alive = attempt.start();
    if (!alive) return;
    startTransition(async () => {
      try {
        const result = await revokeSession(userId, binding, sessionId);
        if (alive()) {
          if (!result.ok && result.code && result.code !== 'SESSION_REVOCATION_UNCONFIRMED')
            setError(result.error ?? null);
          setOutcome(result.ok ? 'confirmed' : 'unconfirmed');
        }
      } catch {
        if (alive()) setOutcome('unconfirmed');
      }
    });
  };
  return (
    <span className="flex shrink-0 flex-col items-end">
      {outcome === 'ready' ? (
        <button
          type="button"
          className="nx-btn-ghost text-danger"
          disabled={pending}
          onClick={revoke}
        >
          <span aria-live="polite">
            {pending ? t('security.sessions.signingOut') : t('security.sessions.signOut')}
          </span>
        </button>
      ) : outcome === 'confirmed' ? (
        <span role="status" className="text-xs text-text-muted">
          {t('security.sessions.signedOutDevice')}
        </span>
      ) : (
        <>
          <span role="alert" className="text-2xs text-danger">
            {error ?? t('security.sessions.revokeUnconfirmed')}
          </span>
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            {t('security.totp.reloadSettings')}
          </button>
        </>
      )}
    </span>
  );
}

export function RevokeOthersButton({ userId, binding, count }: Owner & { count: number }) {
  const t = useT();
  const [pending, startTransition] = useTransition();
  const [ended, setEnded] = useState<number | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useDeviceAttempt();
  const revoke = () => {
    const alive = attempt.start();
    if (!alive) return;
    startTransition(async () => {
      try {
        const result = await revokeOtherSessions(userId, binding);
        if (!alive()) return;
        if (
          result.ok &&
          Number.isInteger(result.sessionsEnded) &&
          result.sessionsEnded >= 0 &&
          result.sessionsEnded <= 2147483647
        ) {
          setEnded(result.sessionsEnded);
        } else {
          if (!result.ok && result.code && result.code !== 'SESSION_REVOCATION_UNCONFIRMED')
            setError(result.error ?? null);
          setUnconfirmed(true);
        }
      } catch {
        if (alive()) setUnconfirmed(true);
      }
    });
  };
  return (
    <span className="flex items-center gap-8">
      {ended !== null ? (
        <span role="status" className="text-xs text-text-muted">
          {t('security.sessions.signedOutOthers', { count: ended })}
        </span>
      ) : null}
      {unconfirmed ? (
        <span role="alert" className="text-xs text-danger">
          {error ?? t('security.sessions.revokeUnconfirmed')}
        </span>
      ) : null}
      {unconfirmed || (ended !== null && count > 0) ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {t('security.totp.reloadSettings')}
        </button>
      ) : count === 0 || ended !== null ? null : (
        <button type="button" className="nx-btn-secondary" disabled={pending} onClick={revoke}>
          <span aria-live="polite">
            {pending ? t('security.sessions.signingOut') : t('security.sessions.signOutOthers')}
          </span>
        </button>
      )}
    </span>
  );
}
