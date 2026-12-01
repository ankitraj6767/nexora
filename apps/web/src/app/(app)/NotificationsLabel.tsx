'use client';

import { useState } from 'react';
import { useRealtimeEvents } from './RealtimeProvider';
import { useT } from '@/i18n/client';

/**
 * "Notifications" with the unread count, kept current by the realtime stream: every `NOTIFICATION` event carries the
 * recipient's new `unreadCount`, so the badge updates the moment something arrives without polling.
 */
export function NotificationsLabel({ initial, label }: { initial: number | null; label: string }) {
  const t = useT();
  const [badge, setBadge] = useState({ serverCount: initial, count: initial ?? 0 });
  // A mounted shell can receive a newly confirmed count without remounting its nav. Retire
  // the prior realtime projection only when that server prop actually changes.
  const hasNewServerCount = initial !== null && badge.serverCount !== initial;
  if (hasNewServerCount) setBadge({ serverCount: initial, count: initial });
  const count = hasNewServerCount ? initial : badge.count;
  useRealtimeEvents((event) => {
    const unread = event.type === 'NOTIFICATION' ? event.d?.unreadCount : undefined;
    if (typeof unread === 'number') {
      setBadge((current) => ({ ...current, count: unread }));
    }
  });
  return (
    <>
      {label}
      {count > 0 ? (
        <span
          data-testid="unread-badge"
          className="ms-6 inline-flex min-w-20 items-center justify-center rounded-full bg-accent px-6 text-2xs font-semibold text-text-on-accent"
        >
          <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
          <span className="sr-only">, {t('nav.unread', { count })}</span>
        </span>
      ) : null}
    </>
  );
}
