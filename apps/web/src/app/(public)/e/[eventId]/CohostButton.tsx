'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { addCohost, removeCohost } from '@/app/(app)/events/event-actions';

type CohostRoster = {
  ids: ReadonlySet<string>;
  confirm: (userId: string, cohost: boolean) => void;
  retireAuthority: (confirmed: boolean) => void;
};
const CohostRosterContext = createContext<CohostRoster | null>(null);

export function CohostRosterProvider({
  initialIds,
  eventId,
  viewerId,
  children,
}: {
  initialIds: string[];
  eventId: string;
  viewerId?: string;
  children: ReactNode;
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(initialIds));
  const [retirement, setRetirement] = useState<'confirmed' | 'unknown' | null>(null);
  const retired = useRef(false);
  const scope = useRef(JSON.stringify([eventId, viewerId]));
  if (
    (viewerId && activeViewer !== viewerId) ||
    scope.current !== JSON.stringify([eventId, viewerId])
  )
    retired.current = true;
  const confirm = (userId: string, cohost: boolean) => {
    // Only the exact row receipt changes the local host roster; independent concurrent rows cannot overwrite each other.
    if (retired.current) return;
    setIds((previous) => {
      const next = new Set(previous);
      if (cohost) next.add(userId);
      else next.delete(userId);
      return next;
    });
  };
  const retireAuthority = (confirmed: boolean) => {
    if (retired.current) return;
    retired.current = true;
    setRetirement(confirmed ? 'confirmed' : 'unknown');
  };
  // An uncertain self step-down might already have revoked management. Never retain its stale
  // private joining link, roster, or controls while waiting to learn actual current access.
  if (retired.current)
    return (
      <section
        className="nx-card p-16 space-y-8"
        role={retirement === 'confirmed' ? 'status' : 'alert'}
      >
        <p>
          {t(
            retirement === 'confirmed'
              ? 'events.cohost.stepDownConfirmed'
              : retirement === 'unknown'
                ? 'events.cohost.stepDownUnconfirmed'
                : 'common.genericError',
          )}
        </p>
        <a href={`/e/${eventId}`} className="nx-btn-secondary">
          {t('events.invite.reload')}
        </a>
      </section>
    );
  return (
    <CohostRosterContext.Provider value={{ ids, confirm, retireAuthority }}>
      {children}
    </CohostRosterContext.Provider>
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

export function CohostButton({
  eventId,
  expectedHostId,
  viewerId,
  userId,
  mode,
  name,
  canAdd = true,
}: {
  eventId: string;
  expectedHostId: string;
  viewerId: string;
  userId: string;
  mode: 'add' | 'remove' | 'step-down';
  name: string;
  canAdd?: boolean;
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const roster = useContext(CohostRosterContext);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const lock = useRef(false),
    terminal = useRef(false),
    mounted = useRef(false),
    retired = useRef(false);
  const lastConfirmed = useRef<boolean | null>(null);
  const scope = useRef(
    JSON.stringify([eventId, expectedHostId, viewerId, userId, mode === 'step-down']),
  );
  if (
    activeViewer !== viewerId ||
    scope.current !==
      JSON.stringify([eventId, expectedHostId, viewerId, userId, mode === 'step-down'])
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const currentMode =
    mode === 'step-down' || !roster ? mode : roster.ids.has(userId) ? 'remove' : 'add';
  const stepDown = currentMode === 'step-down';
  if (
    retired.current ||
    !viewerId ||
    (stepDown ? viewerId !== userId || viewerId === expectedHostId : viewerId !== expectedHostId)
  )
    return null;
  if (currentMode === 'add' && !canAdd) return null;
  function run() {
    const add = currentMode === 'add';
    if (
      lock.current ||
      terminal.current ||
      retired.current ||
      !roster ||
      (!stepDown && lastConfirmed.current === add)
    )
      return;
    lock.current = true;
    setPending(true);
    setError(null);
    const scope = { eventId, expectedHostId, expectedViewerId: viewerId, userId };
    void (async () => {
      try {
        const result = add ? await addCohost(scope) : await removeCohost(scope);
        if (!mounted.current || retired.current) return;
        if (result.ok && result.cohost === add && (!stepDown || result.authorityRetired === true)) {
          if (stepDown) {
            terminal.current = true;
            roster.retireAuthority(true);
            try {
              window.location.assign(`/e/${eventId}`);
            } catch {
              /* Safe review is already visible. */
            }
          } else {
            lastConfirmed.current = add;
            roster.confirm(userId, add);
          }
        } else if (result.ok || result.unconfirmed || stepDown) {
          terminal.current = true;
          if (stepDown) roster.retireAuthority(false);
          else {
            setUnconfirmed(true);
            setError(t('events.cohost.unconfirmed'));
          }
        } else setError(result.error ?? t('events.genericActionError'));
      } catch {
        if (mounted.current && !retired.current) {
          terminal.current = true;
          if (stepDown) roster.retireAuthority(false);
          else {
            setUnconfirmed(true);
            setError(t('events.cohost.unconfirmed'));
          }
        }
      } finally {
        lock.current = false;
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  const label =
    currentMode === 'add'
      ? t('events.cohost.make')
      : currentMode === 'remove'
        ? t('events.cohost.remove')
        : t('events.cohost.stepDown');
  return (
    <span className="flex shrink-0 flex-col items-end">
      {currentMode === 'remove' ? (
        <span className="text-2xs font-semibold text-accent-text">{t('events.cohostBadge')}</span>
      ) : null}
      <button
        type="button"
        className={stepDown ? 'nx-btn-secondary' : 'nx-btn-ghost px-8 text-xs'}
        onClick={run}
        disabled={pending || unconfirmed}
        aria-label={stepDown ? undefined : t('events.cohost.labelFor', { label, name })}
      >
        <span aria-live="polite">{pending ? t('common.saving') : label}</span>
      </button>
      {error ? (
        <span role="alert" className="text-2xs text-danger">
          {error}
        </span>
      ) : null}
      {unconfirmed ? (
        <a
          href={`/e/${eventId}`}
          target="_blank"
          rel="noreferrer"
          className="nx-focusable text-xs underline"
        >
          {t('events.host.reviewCancellation')}
        </a>
      ) : null}
    </span>
  );
}
