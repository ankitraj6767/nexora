'use client';
import { useId, useState } from 'react';
import { useT } from '@/i18n/client';
import { usePageRoleControls } from './PageRoleControlsScope';
import { transferPageOwnership } from '../page-manage-actions';
import {
  validOwnershipTransfer,
  type PageOwnerTarget,
  type PageRoleScope,
} from '@/lib/page-role-receipt';
export function TransferPageOwnership({
  scope,
  target,
  name,
}: {
  scope: PageRoleScope;
  target: PageOwnerTarget;
  name: string;
}) {
  const t = useT(),
    controls = usePageRoleControls(),
    id = useId();
  const [confirming, setConfirming] = useState(false),
    [typed, setTyped] = useState(''),
    [pending, setPending] = useState(false),
    [error, setError] = useState<string | null>(null);
  const disabled = !controls?.ready || pending;
  const run = async () => {
    if (!confirming || !validOwnershipTransfer(scope, target, typed) || !controls?.begin()) return;
    setPending(true);
    setError(null);
    try {
      const result = await transferPageOwnership(scope, target, typed);
      if (result.ok || result.unconfirmed) {
        controls.retire(result.ok, 'transfer');
        return;
      }
      setError(result.error ?? t('pages.roles.errors.generic'));
      controls.release();
    } catch {
      controls.retire(false, 'transfer');
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="min-w-0 w-full space-y-4 sm:w-auto">
      {confirming ? (
        <div className="rounded-lg border border-danger p-8 space-y-8">
          <p className="text-xs text-text">
            {t('pages.roles.transferConfirm', { name, handle: `@${target.handle}` })}
          </p>
          <label htmlFor={id} className="block text-xs text-text-muted">
            {t('pages.roles.transferHandle')}
          </label>
          <input
            id={id}
            value={typed}
            disabled={disabled}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
            className="nx-input"
          />
          <div className="flex flex-wrap gap-4">
            <button
              type="button"
              className="nx-btn-danger px-8 text-2xs"
              disabled={disabled || !validOwnershipTransfer(scope, target, typed)}
              onClick={() => {
                void run();
              }}
            >
              {pending ? t('common.saving') : t('pages.roles.confirmTransfer')}
            </button>
            <button
              type="button"
              className="nx-btn-ghost px-8 text-2xs"
              disabled={disabled}
              onClick={() => {
                setConfirming(false);
                setTyped('');
                setError(null);
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="nx-btn-secondary px-8 text-2xs"
          disabled={disabled}
          aria-label={t('pages.roles.transferLabel', { name })}
          onClick={() => {
            setConfirming(true);
            setTyped('');
            setError(null);
          }}
        >
          {t('pages.roles.transfer')}
        </button>
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
