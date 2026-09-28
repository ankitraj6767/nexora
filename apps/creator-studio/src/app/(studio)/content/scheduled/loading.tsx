/**
 * Loading state for the scheduled-posts list: cards sized like the real ones, so nothing jumps when the
 * list arrives. The skeleton is `aria-hidden` and the state is announced once.
 */
export default function Loading() {
  return (
    <div>
      <div className="nx-skeleton mb-24 h-32 max-w-xs" aria-hidden="true" />
      <div className="space-y-12" aria-hidden="true">
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="nx-card space-y-8 p-16">
            <div className="nx-skeleton h-16 max-w-xs" />
            <div className="nx-skeleton h-16 w-full" />
            <div className="nx-skeleton h-40 max-w-sm" />
          </div>
        ))}
      </div>
      <span className="sr-only" aria-live="polite">
        Loading scheduled posts
      </span>
    </div>
  );
}
