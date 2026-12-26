'use client';

/** Retry reads the same ordinary document and keeps all three independent event cursors. */
export function EventPanelRetry({ label }: { label: string }) {
  return (
    <button
      type="button"
      className="nx-btn-secondary mt-8"
      onClick={() => window.location.reload()}
    >
      {label}
    </button>
  );
}
