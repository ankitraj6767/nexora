'use client';

import { useRef, useTransition } from 'react';
import type { NotificationReadReceipt } from './notification-read-actions';

import { freshNotificationDocument } from './read-navigation';

export function NotificationReadSubmit({
  action,
  fallback,
  label,
  pendingLabel,
  describedBy,
  className,
}: {
  action: () => Promise<NotificationReadReceipt>;
  fallback: string;
  label: string;
  pendingLabel: string;
  describedBy?: string;
  className: string;
}) {
  const lock = useRef(false);
  const [pending, startTransition] = useTransition();
  function submit() {
    if (lock.current) return;
    lock.current = true;
    startTransition(async () => {
      try {
        const receipt = await action();
        freshNotificationDocument(window, receipt?.href ?? fallback, fallback);
      } catch {
        freshNotificationDocument(window, fallback, fallback);
      }
    });
  }
  return (
    <button
      type="button"
      onClick={submit}
      disabled={pending}
      aria-describedby={describedBy}
      className={className}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}
