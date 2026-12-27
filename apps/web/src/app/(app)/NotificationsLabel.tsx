'use client';

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useRealtimeEvents } from './RealtimeProvider';
import { useT } from '@/i18n/client';
import {
  initialBadge,
  realtimeBadge,
  reconcileBadge,
  serverBadge,
  type BadgeState,
} from '@/lib/notification-unread';
import { fetchUnreadBadge, startUnreadReconciliation } from './notification-badge-reconciler';

const BadgeContext = createContext<BadgeState | null>(null);

/** One current-owner badge projection feeds both the rail and the mobile navigation. */
export function NotificationsBadgeProvider({
  owner,
  initial,
  children,
}: {
  owner: string;
  initial: number | null;
  children: React.ReactNode;
}) {
  const [badge, setBadge] = useState(() => initialBadge(owner, initial));
  const latest = useRef(badge);
  // The shell keys this subtree by the current actor, but this also fails closed if called without a key.
  const fromServer =
    badge.owner === owner ? serverBadge(badge, initial) : initialBadge(owner, initial);
  if (fromServer !== badge) {
    latest.current = fromServer;
    setBadge(fromServer);
  }

  const status = useRealtimeEvents((event) => {
    if (latest.current.owner !== owner) return;
    const next = realtimeBadge(latest.current, event);
    if (next !== latest.current) {
      latest.current = next;
      setBadge(next);
    }
  });

  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    return startUnreadReconciliation({
      owner,
      period: () => (statusRef.current === 'live' ? 60_000 : 30_000),
      firstRead: latest.current.freshness === 'unavailable',
      document,
      window,
      revision: () => latest.current.revision,
      read: fetchUnreadBadge,
      apply(at, receipt) {
        if (latest.current.owner !== owner) return;
        const next = reconcileBadge(latest.current, at, receipt);
        if (next !== latest.current) {
          latest.current = next;
          setBadge(next);
        }
      },
      retired: () => latest.current.owner !== owner || latest.current.freshness === 'retired',
    });
  }, [owner]);

  return <BadgeContext.Provider value={fromServer}>{children}</BadgeContext.Provider>;
}

export function NotificationsLabel({ label }: { label: string }) {
  const t = useT();
  const badge = useContext(BadgeContext);
  const count = badge?.count ?? null;
  const known = badge?.freshness === 'confirmed';
  return (
    <>
      {label}
      {count !== null && count > 0 ? (
        <span
          data-testid="unread-badge"
          data-unread-state={known ? 'confirmed' : 'last-known'}
          className="ms-6 inline-flex min-w-20 items-center justify-center rounded-full bg-accent px-6 text-2xs font-semibold text-text-on-accent"
        >
          <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
          <span className="sr-only">, {t('nav.unread', { count })}</span>
          {!known ? <span className="sr-only">, {t('nav.unreadLastKnown')}</span> : null}
        </span>
      ) : !known ? (
        <span
          data-unread-state="unavailable"
          className="ms-6 inline-flex min-w-20 items-center justify-center rounded-full bg-surface px-6 text-2xs text-text-muted"
          title={t('nav.unreadUnavailable')}
        >
          <span aria-hidden="true">?</span>
          <span className="sr-only">, {t('nav.unreadUnavailable')}</span>
        </span>
      ) : null}
    </>
  );
}
