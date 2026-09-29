'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { assignPageRole, removePageRole } from '../page-manage-actions';

const ROLES = ['ADMIN', 'EDITOR', 'ANALYST'] as const;
type AssignableRole = (typeof ROLES)[number];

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
  pageId,
  userId,
  name,
  role,
}: {
  pageId: string;
  userId: string;
  name: string;
  role: AssignableRole;
}) {
  const t = useT();
  const roleLabel = useRoleLabel();
  const router = useRouter();
  const selectId = useId();
  const [selected, setSelected] = useState<AssignableRole>(role);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const change = () => {
    setError(null);
    startTransition(async () => {
      const result = await assignPageRole(pageId, userId, selected);
      if (!result.ok) {
        setError(result.error ?? t('pages.roles.errors.generic'));
        setSelected(role);
        return;
      }
      router.refresh();
    });
  };

  const remove = () => {
    setError(null);
    startTransition(async () => {
      const result = await removePageRole(pageId, userId);
      if (!result.ok) {
        setError(result.error ?? t('pages.roles.errors.generic'));
        return;
      }
      setConfirming(false);
      router.refresh();
    });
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
              disabled={pending}
              className="nx-btn-danger px-8 text-2xs"
            >
              {pending ? t('pages.roles.removing') : t('common.remove')}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={pending}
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
            disabled={pending}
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
              disabled={pending}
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
            disabled={pending}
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

/** Grant a role to somebody found through search. Defaults to the least powerful role. */
export function AddRoleButton({
  pageId,
  userId,
  name,
}: {
  pageId: string;
  userId: string;
  name: string;
}) {
  const t = useT();
  const roleLabel = useRoleLabel();
  const router = useRouter();
  const selectId = useId();
  const [selected, setSelected] = useState<AssignableRole>('ANALYST');
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  const [pending, startTransition] = useTransition();

  if (added) {
    return (
      <p aria-live="polite" className="text-xs text-text-muted">
        {t('pages.roles.granted', { name, role: roleLabel(selected) })}
      </p>
    );
  }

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
          disabled={pending}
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
          disabled={pending}
          aria-label={t('pages.roles.addLabel', { name })}
          className="nx-btn-primary px-8 text-2xs"
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const result = await assignPageRole(pageId, userId, selected);
              if (!result.ok) {
                setError(result.error ?? t('pages.roles.errors.generic'));
                return;
              }
              setAdded(true);
              router.refresh();
            });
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
