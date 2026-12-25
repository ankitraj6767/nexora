'use client';

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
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
type Owner = { userId: string; binding: string };
const LifecycleLock = createContext<{
  busy: boolean;
  acquire: () => boolean;
  release: () => void;
} | null>(null);
export function LifecycleScopeProvider({ children }: { children: ReactNode }) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  return (
    <LifecycleLock.Provider
      value={{
        busy,
        acquire: () => {
          if (locked.current) return false;
          locked.current = true;
          setBusy(true);
          return true;
        },
        release: () => {
          locked.current = false;
          setBusy(false);
        },
      }}
    >
      {children}
    </LifecycleLock.Provider>
  );
}
function useLifecycleAttempt() {
  const gate = useContext(LifecycleLock);
  const mounted = useRef(true);
  const locked = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const start = () => {
    if (!mounted.current || locked.current || !gate?.acquire()) return null;
    locked.current = true;
    const href = window.location.href;
    return () => mounted.current && window.location.href === href;
  };
  const release = () => {
    locked.current = false;
    gate?.release();
  };
  return { start, release, busy: Boolean(gate?.busy) };
}
function CancelDeletionControl({ userId, binding, marker }: Owner & { marker: string }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<'ready' | 'unconfirmed' | 'confirmed' | 'refused'>(
    'ready',
  );
  const [isPending, startTransition] = useTransition();
  const attempt = useLifecycleAttempt();
  function submit() {
    const alive = attempt.start();
    if (!alive) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await cancelDeletion(userId, binding, marker);
        if (!alive()) return;
        if (result.ok) setOutcome('confirmed');
        else if ('unconfirmed' in result) setOutcome('unconfirmed');
        else {
          setError(result.error || t('accountData.cancelDeletionFailed'));
          setOutcome('refused');
        }
      } catch {
        if (alive()) setOutcome('unconfirmed');
      }
    });
  }
  return (
    <div className="mt-12">
      <button
        type="button"
        onClick={submit}
        disabled={isPending || outcome !== 'ready' || attempt.busy}
        className="nx-btn-primary"
      >
        <span aria-live="polite">
          {isPending ? t('accountData.cancelling') : t('accountData.keepAccount')}
        </span>
      </button>
      {outcome === 'unconfirmed' ? (
        <p role="alert" className="mt-8 text-xs text-danger">
          {t('accountData.cancelDeletionUnconfirmed')}
        </p>
      ) : error ? (
        <p role="alert" className="mt-8 text-xs text-danger">
          {error}
        </p>
      ) : null}
      {outcome !== 'ready' ? (
        <a href="/settings/account?deletionStatus=check" className="nx-btn-secondary mt-8">
          {t('accountData.checkDeletionStatus')}
        </a>
      ) : null}
    </div>
  );
}

export function DangerZone(
  props: Owner & ({ mode: 'deactivate' | 'delete' } | { mode: 'cancel-deletion'; marker: string }),
) {
  if (props.mode === 'cancel-deletion') return <CancelDeletionControl {...props} />;
  return <ChangeAccountControl {...props} />;
}

function ChangeAccountControl({
  mode,
  userId,
  binding,
}: Owner & { mode: 'deactivate' | 'delete' }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const attempt = useLifecycleAttempt();

  const isDelete = mode === 'delete';

  if (unconfirmed) {
    return (
      <div role="alert" className="mt-12 space-y-8 text-sm text-danger">
        <p>{t('accountData.lifecycleUnconfirmed')}</p>
        <a href="/settings/account?deletionStatus=check" className="nx-btn-secondary">
          {t('accountData.checkDeletionStatus')}
        </a>
      </div>
    );
  }
  if (!open) {
    return (
      <div className="mt-12">
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={attempt.busy}
          className={isDelete ? 'nx-btn-danger' : 'nx-btn-secondary'}
        >
          {isDelete ? t('accountData.deleteTitle') : t('accountData.deactivateAccount')}
        </button>
      </div>
    );
  }

  function submit() {
    const alive = attempt.start();
    if (!alive) return;
    setError(null);
    const frozenPassword = password;
    const frozenReason = reason;
    const retire = () => {
      setPassword('');
      setReason('');
      setOpen(false);
      setUnconfirmed(true);
    };
    startTransition(async () => {
      try {
        const result = isDelete
          ? await deleteAccount(userId, binding, frozenPassword, frozenReason)
          : await deactivateAccount(userId, binding, frozenReason);
        if (!alive()) return;
        if (result.ok) {
          setPassword('');
          setReason('');
          router.push('/login');
        } else if (
          result.code &&
          ['INVALID_CREDENTIALS', 'VALIDATION_FAILED'].includes(result.code)
        ) {
          setError(result.error ?? t('accountData.failed'));
          setPassword('');
          attempt.release();
        } else retire();
      } catch {
        if (alive()) retire();
      }
    });
  }

  return (
    <div className="mt-12 space-y-12 border-t border-border pt-12">
      <p className="text-sm text-text">
        {isDelete ? t('accountData.deleteConfirmBody') : t('accountData.deactivateConfirmBody')}
      </p>

      {isDelete ? (
        <div>
          <label htmlFor="danger-password" className="nx-label">
            {t('accountData.yourPassword')}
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
            disabled={isPending}
          />
        </div>
      ) : null}

      <div>
        <label htmlFor="danger-reason" className="nx-label">
          {t('accountData.reason')}{' '}
          <span className="font-normal text-text-muted">{t('accountData.optional')}</span>
        </label>
        <input
          id="danger-reason"
          type="text"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={500}
          disabled={isPending}
          className="nx-input"
        />
        <p className="mt-4 text-xs text-text-subtle">{t('accountData.reasonHelp')}</p>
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
          {t('common.cancel')}
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={isPending || attempt.busy || (isDelete && password === '')}
          className={isDelete ? 'nx-btn-danger' : 'nx-btn-secondary'}
        >
          <span aria-live="polite">
            {isPending
              ? isDelete
                ? t('accountData.scheduling')
                : t('accountData.deactivating')
              : isDelete
                ? t('accountData.deleteMine')
                : t('accountData.deactivateTitle')}
          </span>
        </button>
      </div>
    </div>
  );
}
