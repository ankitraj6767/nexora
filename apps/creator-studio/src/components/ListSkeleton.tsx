/**
 * A loading state shaped like a list of cards, for a route's `loading.tsx`. The skeleton is `aria-hidden` and the
 * state is announced once, the same pattern as the scheduled-posts list.
 */
export function ListSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div>
      <div className="nx-skeleton mb-24 h-32 max-w-xs" aria-hidden="true" />
      <div className="space-y-12" aria-hidden="true">
        {Array.from({ length: rows }).map((_, index) => (
          <div key={index} className="nx-card space-y-8 p-16">
            <div className="nx-skeleton h-16 max-w-xs" />
            <div className="nx-skeleton h-16 w-full" />
            <div className="nx-skeleton h-40 max-w-sm" />
          </div>
        ))}
      </div>
      <span className="sr-only" aria-live="polite">
        {label}
      </span>
    </div>
  );
}
