'use client';

import { useEffect, useRef } from 'react';

/**
 * The error state for a studio screen whose data could not be loaded: what failed, and a retry.
 *
 * Rendered by a route's `error.tsx`. Focus moves to the heading so a keyboard or screen-reader user lands on the
 * explanation rather than somewhere in the rail. The digest is the server's correlation id for the failure — never
 * the error's message, which on the server can carry internals — so support can find it.
 */
export function RouteError({
  what,
  error,
  reset,
}: {
  what: string;
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <div role="alert" className="nx-card p-24">
      <h1 ref={heading} tabIndex={-1} className="text-lg outline-none">
        We couldn’t load {what}
      </h1>
      <p className="mt-4 text-sm text-text-muted">
        Something went wrong on our side or the connection dropped. Your data is unchanged.
      </p>
      {error.digest ? (
        <p className="mt-4 text-xs text-text-subtle">Reference: {error.digest}</p>
      ) : null}
      <button type="button" className="nx-btn-primary mt-16" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
