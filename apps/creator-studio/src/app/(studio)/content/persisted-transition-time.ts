/** Exact wire Instant with seconds plus its original nanoseconds, not Date's millisecond truncation. */
function instant(value: string): { seconds: number; nanos: number } | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) return null;
  const ms = Date.parse(match[1] + 'Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== match[1]) return null;
  return { seconds: ms / 1000, nanos: Number((match[2] ?? '').padEnd(9, '0')) };
}

/**
 * Mutation receipts are projected from a managed Java Instant before the transaction ends.
 * The independent read sees PostgreSQL timestamptz precision instead. The exact pgjdbc round-half-up
 * conversion, including a second rollover, is the only nonidentical instant accepted here.
 * Do not use this for a preflight/stale comparison or for the existing creation timestamp.
 */
export function samePersistedTransitionTime(
  mutation: string | null,
  persisted: string | null,
): boolean {
  if (mutation === null || persisted === null) return mutation === persisted;
  const written = instant(mutation);
  const read = instant(persisted);
  if (!written || !read) return false;
  if (written.seconds === read.seconds && written.nanos === read.nanos) return true;
  const rounded = Math.floor((written.nanos + 500) / 1000) * 1000;
  return (
    read.seconds === written.seconds + (rounded === 1_000_000_000 ? 1 : 0) &&
    read.nanos === rounded % 1_000_000_000
  );
}
