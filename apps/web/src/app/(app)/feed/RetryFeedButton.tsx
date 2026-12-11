'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';

/** Refetch the current page in place, preserving its feed tab and pagination cursor. */
export function RetryFeedButton({ label }: { label: string }) {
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
