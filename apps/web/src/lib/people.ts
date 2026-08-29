import { api } from './api';
import type { ProfileSummary } from './types';

/**
 * Turns bare user ids into renderable people.
 *
 * <h2>Why every list needs this</h2>
 * The graph and notification APIs return ids and nothing else, and that is the right design rather than
 * an oversight: `socialgraph` returns ids so it does not have to depend on `profiles`, and a
 * notification stores an `actorId` instead of a denormalised display name that would drift out of date.
 * The cost lands here — a client with a friends list, a block list, a request tray or a notification
 * tray has ids it cannot draw.
 *
 * <h2>A missing id is not an error</h2>
 * `GET /users/summaries` omits ids the viewer may not see, so the returned map is routinely smaller
 * than the input. That is the privacy gate working: a blocked or private account must be
 * indistinguishable from one that does not exist. Callers render the gap honestly — see
 * `PersonRow`'s unavailable branch — rather than retrying or treating it as a failure.
 */

/** The server's ceiling on one request. Larger inputs are chunked rather than truncated. */
const MAX_IDS_PER_REQUEST = 100;

/**
 * Fetches summaries for a set of ids, keyed by id.
 *
 * Deduplicates and chunks, so a caller can hand over whatever its list produced without first
 * worrying about the server's limit or about the same actor appearing on six notification rows.
 *
 * Chunks are requested in parallel. A failed chunk yields no entries rather than rejecting the whole
 * call: a list that renders most of its rows and marks the rest unavailable is far better than a page
 * that fails outright because one request in four did.
 *
 * @returns a map from user id to summary. Ids that were not visible are absent
 */
export async function hydratePeople(ids: string[]): Promise<Map<string, ProfileSummary>> {
  const distinct = [...new Set(ids.filter((id) => id !== ''))];
  if (distinct.length === 0) {
    return new Map();
  }

  const chunks: string[][] = [];
  for (let index = 0; index < distinct.length; index += MAX_IDS_PER_REQUEST) {
    chunks.push(distinct.slice(index, index + MAX_IDS_PER_REQUEST));
  }

  const results = await Promise.all(
    chunks.map((chunk) =>
      api<ProfileSummary[]>(`/api/v1/users/summaries?ids=${chunk.join(',')}`).catch(() => []),
    ),
  );

  const people = new Map<string, ProfileSummary>();
  for (const summary of results.flat()) {
    people.set(summary.userId, summary);
  }
  return people;
}

/**
 * The name to show for a person, given whatever hydration returned.
 *
 * Falls back to the handle, then to "Someone". Never to the raw id: a UUID on screen is meaningless to
 * the reader, looks like a bug, and republishes an identifier the viewer had no particular right to
 * keep.
 *
 * <h2>"Someone" is now a correct answer rather than a placeholder</h2>
 * The notification tray already rendered every actor as the literal word "Someone", and that was a
 * defect — not because the word is wrong, but because it was applied to *everyone*, including actors the
 * viewer could perfectly well see. With hydration in place the word survives only where it is true: the
 * summary is absent precisely when the account is blocked, private or gone, and naming it in that case
 * would defeat the gate that withheld it.
 */
export function personName(summary: ProfileSummary | undefined): string {
  return summary?.displayName ?? (summary?.handle ? `@${summary.handle}` : 'Someone');
}
