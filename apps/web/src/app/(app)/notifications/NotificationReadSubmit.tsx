'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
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
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const [pending, startTransition] = useTransition();
  function submit() {
    if (!mounted || lock.current) return;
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
      disabled={!mounted || pending}
      aria-describedby={describedBy}
      className={className}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}
