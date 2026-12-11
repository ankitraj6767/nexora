'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';

/** Re-read the current tray without switching category or replaying a read acknowledgement. */
export function RetryNotificationsButton({ label }: { label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      className="nx-btn-secondary mt-16"
      disabled={pending}
      aria-busy={pending}
      onClick={() => {
        startTransition(() => router.refresh());
      }}
    >
      {label}
    </button>
  );
}
