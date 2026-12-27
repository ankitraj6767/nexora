'use server';
import { api } from '@/lib/api';
import { exactOwnHighlights, storyArchiveOwner } from '@/lib/story-archive-receipt';
import type { StoryHighlightView } from '@/lib/types';
import { readOwnHighlight, readOwnHighlights } from './story-archive-reads';

type Receipt =
  | { kind: 'confirmed'; confirmedCount: number; items: StoryHighlightView[] | null }
  | { kind: 'review'; confirmedCount: number | null }
  | { kind: 'retired' | 'rejected' };

/** Existing native add is one desired membership per POST200. Never infer inserted count from
 * a summary or replay a partially completed selection. Every next action requires a current
 * exact detail proving the earlier selected memberships still present. */
export async function addOwnHighlightSelection(input: {
  owner: string;
  highlightId: string;
  storyIds: string[];
}): Promise<Receipt> {
  if (typeof input !== 'object' || input === null) return { kind: 'rejected' };
  if (!storyArchiveOwner(input.owner)) return { kind: 'retired' };
  if (
    !storyArchiveOwner(input.highlightId) ||
    !Array.isArray(input.storyIds) ||
    input.storyIds.length < 1 ||
    input.storyIds.length > 100 ||
    !input.storyIds.every(storyArchiveOwner) ||
    new Set(input.storyIds).size !== input.storyIds.length
  )
    return { kind: 'rejected' };
  const { owner, highlightId } = input,
    requested = [...input.storyIds];
  let confirmedCount: number | null = null;
  try {
    let current = await readOwnHighlight(owner, highlightId);
    if (current.kind === 'retired') return { kind: 'retired' };
    if (current.kind !== 'ready' || current.owner !== owner)
      return { kind: 'review', confirmedCount };
    let membership = new Set(current.value.stories.map((row) => row.id));
    const count = () => requested.filter((id) => membership.has(id)).length;
    confirmedCount = count();
    for (const storyId of requested) {
      if (membership.has(storyId)) continue;
      const previous = requested.filter((id) => membership.has(id));
      // Receipt is a summary, not proof of the selected association. No retry after any outcome.
      const summary = exactOwnHighlights(
        [
          await api<unknown>(`/api/v1/stories/highlights/${highlightId}/stories`, {
            method: 'POST',
            body: { storyId },
            expectedStatus: 200,
            noRetry: true,
            rejectRedirect: true,
          }),
        ],
        owner,
      )?.[0];
      if (summary?.id !== highlightId) return { kind: 'review', confirmedCount };
      current = await readOwnHighlight(owner, highlightId);
      if (current.kind !== 'ready' || current.owner !== owner)
        return { kind: 'review', confirmedCount };
      membership = new Set(current.value.stories.map((row) => row.id));
      confirmedCount = count();
      if (!membership.has(storyId) || previous.some((id) => !membership.has(id)))
        return { kind: 'review', confirmedCount };
    }
    if (confirmedCount !== requested.length) return { kind: 'review', confirmedCount };
    let items: StoryHighlightView[] | null = null;
    try {
      const list = await readOwnHighlights(owner);
      if (list.kind === 'ready' && list.owner === owner) items = list.value;
    } catch {
      // Membership was confirmed by current own detail; independent list can remain unavailable.
    }
    return { kind: 'confirmed', confirmedCount, items };
  } catch {
    return { kind: 'review', confirmedCount };
  }
}
