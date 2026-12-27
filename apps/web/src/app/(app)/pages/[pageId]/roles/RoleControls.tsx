'use client';

import { useId, useState } from 'react';
import { usePageRoleControls } from './PageRoleControlsScope';
import {
  PAGE_ROLES as ROLES,
  isAssignablePageRole,
  type AssignablePageRole as AssignableRole,
  type PageRoleTarget,
  type PageRoleScope,
} from '@/lib/page-role-receipt';
import { useT } from '@/i18n/client';
import { assignPageRole, removePageRole } from '../page-manage-actions';

function useRoleLabel() {
  const t = useT();
  return (role: AssignableRole) =>
    role === 'ADMIN'
      ? t('pages.roles.role.ADMIN')
      : role === 'EDITOR'
        ? t('pages.roles.role.EDITOR')
        : t('pages.roles.role.ANALYST');
}

/**
 * Change or remove one person's role. Not offered for yourself or the owner — the server refuses both — so the
 * page renders an explanation there instead of this.
 *
 * Nothing is optimistic: the roster is re-read after the server confirms, because a demotion can be refused
 * (`LAST_ADMIN`) depending on who else holds the role at that moment.
 */
export function RoleControls({
  scope,
  target,
  name,
  role,
}: {
  scope: PageRoleScope;
  target: Extract<PageRoleTarget, { kind: 'member' }>;
  name: string;
  role: AssignableRole;
}) {
  const t = useT();
  const roleLabel = useRoleLabel();
  const controls = usePageRoleControls();
  const selectId = useId();
  const [selected, setSelected] = useState<AssignableRole>(role);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const disabled = !controls?.ready || pending;
  const run = async (remove: boolean) => {
    if (!controls?.begin()) return;
    setError(null);
    setPending(true);
    try {
      const result = remove
        ? await removePageRole(scope, target)
        : await assignPageRole(scope, target, selected);
      if (result.ok || result.unconfirmed) {
        controls.retire(result.ok);
        return;
      }
      setError(result.error ?? t('pages.roles.errors.generic'));
      controls.release();
    } catch {
      controls.retire(false);
    } finally {
      setPending(false);
    }
  };
  const change = () => {
    if (isAssignablePageRole(selected) && selected !== role) void run(false);
  };
  const remove = () => {
    void run(true);
  };

  return (
    <div className="flex w-full flex-col items-end gap-4 sm:w-auto">
      {confirming ? (
        <div className="space-y-4 rounded-md border border-danger p-8">
          <p className="text-2xs text-text">{t('pages.roles.removeConfirm', { name })}</p>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={remove}
              disabled={disabled}
              className="nx-btn-danger px-8 text-2xs"
            >
              {pending ? t('pages.roles.removing') : t('common.remove')}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={disabled}
              className="nx-btn-ghost px-8 text-2xs"
            >
              {t('pages.roles.keep')}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          <label htmlFor={selectId} className="sr-only">
            {t('pages.roles.roleFor', { name })}
          </label>
          <select
            id={selectId}
            value={selected}
            onChange={(event) => setSelected(event.target.value as AssignableRole)}
            disabled={disabled}
            className="nx-input w-auto py-4 text-xs"
          >
            {ROLES.map((option) => (
              <option key={option} value={option}>
                {roleLabel(option)}
              </option>
            ))}
          </select>
          {selected !== role ? (
            <button
              type="button"
              onClick={change}
              disabled={disabled}
              className="nx-btn-primary px-8 text-2xs"
            >
              <span aria-live="polite">
                {pending ? t('common.saving') : t('pages.roles.change')}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={disabled}
            aria-label={t('pages.roles.removeLabel', { name })}
            className="nx-btn-ghost px-8 text-2xs text-danger"
          >
            {t('common.remove')}
          </button>
        </div>
      )}
      {error ? (
        <p role="alert" className="max-w-prose text-end text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Set a desired role for a currently visible search candidate. The native upsert can also change a role. */
export function AddRoleButton({
  scope,
  target,
  name,
}: {
  scope: PageRoleScope;
  target: Extract<PageRoleTarget, { kind: 'search' }>;
  name: string;
}) {
  const t = useT();
  const roleLabel = useRoleLabel();
  const controls = usePageRoleControls();
  const selectId = useId();
  const [selected, setSelected] = useState<AssignableRole>('ANALYST');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const disabled = !controls?.ready || pending;
  const run = async () => {
    if (!isAssignablePageRole(selected) || !controls?.begin()) return;
    setError(null);
    setPending(true);
    try {
      const result = await assignPageRole(scope, target, selected);
      if (result.ok || result.unconfirmed) {
        controls.retire(result.ok);
        return;
      }
      setError(result.error ?? t('pages.roles.errors.generic'));
      controls.release();
    } catch {
      controls.retire(false);
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex flex-col items-end gap-4">
      <div className="flex items-center gap-4">
        <label htmlFor={selectId} className="sr-only">
          {t('pages.roles.roleFor', { name })}
        </label>
        <select
          id={selectId}
          value={selected}
          onChange={(event) => setSelected(event.target.value as AssignableRole)}
          disabled={disabled}
          className="nx-input w-auto py-4 text-xs"
        >
          {ROLES.map((option) => (
            <option key={option} value={option}>
              {roleLabel(option)}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={disabled}
          aria-label={t('pages.roles.addLabel', { name })}
          className="nx-btn-primary px-8 text-2xs"
          onClick={() => {
            void run();
          }}
        >
          <span aria-live="polite">{pending ? t('pages.roles.adding') : t('pages.roles.add')}</span>
        </button>
      </div>
      {error ? (
        <p role="alert" className="max-w-prose text-end text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
