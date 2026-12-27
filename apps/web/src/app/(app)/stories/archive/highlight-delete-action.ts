'use server';
import { api } from '@/lib/api';
import { storyArchiveOwner } from '@/lib/story-archive-receipt';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import type { StoryHighlightView } from '@/lib/types';
import { readOwnHighlight, readOwnHighlights } from './story-archive-reads';

export type HighlightDeleteSelection = {
  title: string;
  audience: string;
  storyCount: number;
  coverStoryId: string | null;
  updatedAt: string;
};
export type HighlightDeleteReceipt =
  | { kind: 'confirmed'; items: StoryHighlightView[] }
  | { kind: 'review' | 'retired' | 'rejected' };
function same(view: StoryHighlightView, expected: HighlightDeleteSelection) {
  return (
    view.title === expected.title &&
    view.audience === expected.audience &&
    view.storyCount === expected.storyCount &&
    (view.cover?.storyId ?? null) === expected.coverStoryId &&
    view.updatedAt === expected.updatedAt
  );
}
/** Existing native delete removes only the selected highlight association, not its stories.
 * Confirm current selected own detail, native204, and complete own list absence. No blind
 * replay or claim that an unrelated concurrent change is impossible. */
export async function deleteOwnHighlight(input: {
  owner: string;
  highlightId: string;
  expected: HighlightDeleteSelection;
}): Promise<HighlightDeleteReceipt> {
  if (typeof input !== 'object' || input === null) return { kind: 'rejected' };
  if (!storyArchiveOwner(input.owner)) return { kind: 'retired' };
  if (
    !storyArchiveOwner(input.highlightId) ||
    typeof input.expected !== 'object' ||
    input.expected === null ||
    typeof input.expected.title !== 'string' ||
    !input.expected.title.trim() ||
    !['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'].includes(input.expected.audience) ||
    !Number.isSafeInteger(input.expected.storyCount) ||
    input.expected.storyCount < 0 ||
    input.expected.storyCount > 100 ||
    (input.expected.coverStoryId !== null && !storyArchiveOwner(input.expected.coverStoryId)) ||
    !canonicalInboxBefore(input.expected.updatedAt)
  )
    return { kind: 'rejected' };
  const { owner, highlightId } = input,
    expected = { ...input.expected };
  try {
    const before = await readOwnHighlight(owner, highlightId);
    if (before.kind === 'retired') return { kind: 'retired' };
    if (
      before.kind !== 'ready' ||
      before.owner !== owner ||
      !same(before.value.highlight, expected)
    )
      return { kind: 'review' };
    const removed = await api<unknown>(`/api/v1/stories/highlights/${highlightId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    if (removed !== undefined) return { kind: 'review' };
    const current = await readOwnHighlights(owner);
    if (
      current.kind !== 'ready' ||
      current.owner !== owner ||
      current.value.some((row) => row.id === highlightId)
    )
      return { kind: 'review' };
    return { kind: 'confirmed', items: current.value };
  } catch {
    return { kind: 'review' };
  }
}
