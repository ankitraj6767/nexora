import { TableSkeleton } from './Panel';

/**
 * The console's default loading state.
 *
 * Every screen here is server-rendered against several API calls, so navigation has a real gap. A
 * shared `loading.tsx` means the gap shows a skeleton in the shell rather than a blank main region —
 * which, in a layout with a persistent rail, is indistinguishable from a broken link.
 */
export default function Loading() {
  return (
    <div className="nx-card overflow-hidden">
      <div className="border-b border-border px-16 py-12">
        <div className="nx-skeleton h-16 w-48" aria-hidden="true" />
      </div>
      <TableSkeleton rows={6} columns={4} />
    </div>
  );
}
