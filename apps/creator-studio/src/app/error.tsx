'use client';

import { useEffect, useRef } from 'react';

/** A render failure is recoverable and must never clear a session or disclose a server error body. */
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-lg px-16 py-48">
      <div role="alert" className="nx-card p-24">
        <h1 ref={heading} tabIndex={-1} className="text-lg outline-none">
          We couldn&rsquo;t load Creator Studio
        </h1>
        <p className="mt-8 text-sm text-text-muted">
          The service could not complete this request. This does not mean your session ended. Try
          again when your connection is available.
        </p>
        {error.digest ? (
          <p className="mt-8 text-xs text-text-subtle">Reference: {error.digest}</p>
        ) : null}
        <button type="button" className="nx-btn-primary mt-16" onClick={reset}>
          Try again
        </button>
      </div>
    </main>
  );
}
