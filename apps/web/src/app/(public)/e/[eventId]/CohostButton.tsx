'use client';

import { createContext, useContext, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { addCohost, removeCohost } from '@/app/(app)/events/event-actions';

type CohostRoster = {
  ids: ReadonlySet<string>;
  confirm: (userId: string, cohost: boolean) => void;
};

const CohostRosterContext = createContext<CohostRoster | null>(null);

export function CohostRosterProvider({
  initialIds,
  children,
}: {
  initialIds: string[];
  children: ReactNode;
}) {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(initialIds));
  const confirm = (userId: string, cohost: boolean) => {
    // Apply only the row this request changed. Responses for independent rows
    // can arrive out of order, and a full response would undo a later change.
    setIds((previous) => {
      const next = new Set(previous);
      if (cohost) next.add(userId);
      else next.delete(userId);
      return next;
    });
  };
  return (
    <CohostRosterContext.Provider value={{ ids, confirm }}>{children}</CohostRosterContext.Provider>
  );
}

export function CohostCount() {
  const t = useT();
  const count = useContext(CohostRosterContext)?.ids.size ?? 0;
  return count > 0 ? (
    <>
      <span aria-hidden="true"> · </span>
      {t('events.withCohosts', { count })}
    </>
  ) : null;
}

/**
 * Make an attendee a co-host, or remove one. The host only — a co-host who could appoint co-hosts could dilute
 * the host's control of their own event, and the server refuses it. Offered only on rows of people who have
 * answered, because the server refuses anybody who has not (`NOT_ATTENDING`).
 *
 * `mode: 'step-down'` is the co-host's own exit, which the server allows them.
 */
export function CohostButton({
  eventId,
  userId,
  mode,
  name,
  canAdd = true,
}: {
  eventId: string;
  userId: string;
  mode: 'add' | 'remove' | 'step-down';
  name: string;
  canAdd?: boolean;
}) {
  const router = useRouter();
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const roster = useContext(CohostRosterContext);
  const currentMode =
    mode === 'step-down' || !roster ? mode : roster.ids.has(userId) ? 'remove' : 'add';

  const run = () => {
    setError(null);
    startTransition(async () => {
      const result =
        currentMode === 'add'
          ? await addCohost(eventId, userId)
          : await removeCohost(eventId, userId);
      if (!result.ok) {
        setError(result.error ?? t('events.genericActionError'));
        return;
      }
      if (
        mode === 'step-down' ||
        !roster ||
        result.event?.id !== eventId ||
        !Array.isArray(result.event.cohostIds)
      ) {
        router.refresh();
        return;
      }
      roster.confirm(userId, result.event.cohostIds.includes(userId));
    });
  };

  const label =
    currentMode === 'add'
      ? t('events.cohost.make')
      : currentMode === 'remove'
        ? t('events.cohost.remove')
        : t('events.cohost.stepDown');

  if (currentMode === 'add' && !canAdd) return null;

  return (
    <span className="flex shrink-0 flex-col items-end">
      {currentMode === 'remove' ? (
        <span className="text-2xs font-semibold text-accent-text">{t('events.cohostBadge')}</span>
      ) : null}
      <button
        type="button"
        className={mode === 'step-down' ? 'nx-btn-secondary' : 'nx-btn-ghost px-8 text-xs'}
        onClick={run}
        disabled={pending}
        aria-label={mode === 'step-down' ? undefined : t('events.cohost.labelFor', { label, name })}
      >
        <span aria-live="polite">{pending ? t('common.saving') : label}</span>
      </button>
      {error ? (
        <span role="alert" className="text-2xs text-danger">
          {error}
        </span>
      ) : null}
    </span>
  );
}
