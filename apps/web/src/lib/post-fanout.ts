import { setTimeout as pause } from 'node:timers/promises';

/**
 * Observe an already committed post in its author's feed before one revalidation. The deadline
 * covers both the delays and the reads, not just the number of attempts. Aborting an observation
 * never changes the publish result and never replays a post.
 */
export async function observePostFanout(
  read: (signal: AbortSignal) => Promise<boolean>,
  { interval = 400, attempts = 8, budget = 4_000 } = {},
): Promise<boolean> {
  const signal = AbortSignal.timeout(budget);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await pause(interval, undefined, { signal });
      if (await read(signal)) return true;
    } catch {
      if (signal.aborted) return false;
      // A failed observation isn't a failed publication. Another bounded read may succeed.
    }
  }
  return false;
}
