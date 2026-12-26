'use client';

/** Explicit retry reads the current ordinary document, not a same-document hash move or a
 * different cursor. The read has no write side effects. */
export function PageTimelineRetry({ label }: { label: string }) {
  return (
    <button
      type="button"
      className="nx-btn-secondary mt-16"
      onClick={() => window.location.reload()}
    >
      {label}
    </button>
  );
}
