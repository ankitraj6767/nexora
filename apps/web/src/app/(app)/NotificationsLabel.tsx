'use client';

import { useState } from 'react';
import { useRealtimeEvents } from './RealtimeProvider';

/**
 * "Notifications" with the unread count, kept current by the realtime stream: every `NOTIFICATION` event carries the
 * recipient's new `unreadCount`, so the badge updates the moment something arrives without polling.
 */
export function NotificationsLabel({ initial }: { initial: number }) {
  const [count, setCount] = useState(initial);
  useRealtimeEvents((event) => {
    const unread = event.type === 'NOTIFICATION' ? event.d?.unreadCount : undefined;
    if (typeof unread === 'number') {
      setCount(unread);
    }
  });
  return (
    <>
      Notifications
      {count > 0 ? (
        <span
          data-testid="unread-badge"
          className="ml-6 inline-flex min-w-20 items-center justify-center rounded-full bg-accent px-6 text-2xs font-semibold text-text-on-accent"
        >
          <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
          <span className="sr-only">, {count} new</span>
        </span>
      ) : null}
    </>
  );
}
