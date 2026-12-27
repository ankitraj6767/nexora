'use server';
import { api } from '@/lib/api';
import { storyArchiveOwner } from '@/lib/story-archive-receipt';
import type { StoryHighlightDetail, StoryHighlightView } from '@/lib/types';
import { readOwnHighlight, readOwnHighlights } from './story-archive-reads';

export type HighlightRemoveReceipt =
  | { kind: 'confirmed'; detail: StoryHighlightDetail; items: StoryHighlightView[] | null }
  | { kind: 'review' | 'retired' | 'rejected' };

/** Remove only the currently verified selected own highlight membership. Native204 alone
 * does not authorize a guessed count/cover/current list, so read its exact own detail again. */
export async function removeOwnHighlightStory(input: {
  owner: string;
  highlightId: string;
  storyId: string;
}): Promise<HighlightRemoveReceipt> {
  if (typeof input !== 'object' || input === null) return { kind: 'rejected' };
  if (!storyArchiveOwner(input.owner)) return { kind: 'retired' };
  if (!storyArchiveOwner(input.highlightId) || !storyArchiveOwner(input.storyId))
    return { kind: 'rejected' };
  const { owner, highlightId, storyId } = input;
  try {
    const before = await readOwnHighlight(owner, highlightId);
    if (before.kind === 'retired') return { kind: 'retired' };
    if (
      before.kind !== 'ready' ||
      before.owner !== owner ||
      !before.value.stories.some((row) => row.id === storyId)
    )
      return { kind: 'review' };
    const removed = await api<unknown>(
      `/api/v1/stories/highlights/${highlightId}/stories/${storyId}`,
      {
        method: 'DELETE',
        expectedStatus: 204,
        noRetry: true,
        rejectRedirect: true,
      },
    );
    if (removed !== undefined) return { kind: 'review' };
    const after = await readOwnHighlight(owner, highlightId);
    if (
      after.kind !== 'ready' ||
      after.owner !== owner ||
      after.value.stories.some((row) => row.id === storyId)
    )
      return { kind: 'review' };
    let items: StoryHighlightView[] | null = null;
    try {
      const list = await readOwnHighlights(owner);
      if (list.kind === 'ready' && list.owner === owner) items = list.value;
    } catch {
      // Native204 and current detail already confirmed; independent list may be unavailable.
    }
    return { kind: 'confirmed', detail: after.value, items };
  } catch {
    return { kind: 'review' };
  }
}
