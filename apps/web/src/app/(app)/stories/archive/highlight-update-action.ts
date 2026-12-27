'use server';
import { api, ApiError } from '@/lib/api';
import { exactOwnHighlights, storyArchiveOwner } from '@/lib/story-archive-receipt';
import type { StoryHighlightDetail, StoryHighlightView } from '@/lib/types';
import { readOwnHighlight, readOwnHighlights } from './story-archive-reads';

export type HighlightUpdateField = 'title' | 'audience' | 'coverStoryId';
export type HighlightUpdateReceipt =
  | { kind: 'confirmed'; detail: StoryHighlightDetail; items: StoryHighlightView[] | null }
  | { kind: 'review' | 'retired' | 'rejected' };
const AUDIENCES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'];
function titleValue(value: string): string | null {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > 40 ||
    Array.from(trimmed).some((character) => {
      const code = character.codePointAt(0) ?? -1;
      return (code >= 0 && code <= 31) || (code >= 127 && code <= 159);
    })
  )
    return null;
  return trimmed;
}
function fieldValue(view: StoryHighlightView, field: HighlightUpdateField): string | null {
  if (field === 'title') return view.title;
  if (field === 'audience') return view.audience ?? null;
  return view.cover?.storyId ?? null;
}
/** Only the intended field is sent. Current preflight prevents known stale edits; native PATCH
 * does not expose an atomic expected version, so no same-field CAS or concurrency claim. */
export async function updateOwnHighlightField(input: {
  owner: string;
  highlightId: string;
  field: HighlightUpdateField;
  expected: string | null;
  value: string;
}): Promise<HighlightUpdateReceipt> {
  if (typeof input !== 'object' || input === null) return { kind: 'rejected' };
  if (!storyArchiveOwner(input.owner)) return { kind: 'retired' };
  if (
    !storyArchiveOwner(input.highlightId) ||
    !['title', 'audience', 'coverStoryId'].includes(input.field) ||
    typeof input.value !== 'string'
  )
    return { kind: 'rejected' };
  const { owner, highlightId, field, expected } = input;
  const desired =
    field === 'title'
      ? titleValue(input.value)
      : field === 'audience'
        ? AUDIENCES.includes(input.value)
          ? input.value
          : null
        : storyArchiveOwner(input.value)
          ? input.value
          : null;
  if (
    !desired ||
    (expected !== null && typeof expected !== 'string') ||
    (field !== 'coverStoryId' && expected === null)
  )
    return { kind: 'rejected' };
  if (expected === desired) return { kind: 'rejected' };
  try {
    const before = await readOwnHighlight(owner, highlightId);
    if (before.kind === 'retired') return { kind: 'retired' };
    if (
      before.kind !== 'ready' ||
      before.owner !== owner ||
      fieldValue(before.value.highlight, field) !== expected ||
      (field === 'coverStoryId' && !before.value.stories.some((row) => row.id === desired))
    )
      return { kind: 'review' };
    let changed: unknown;
    try {
      changed = await api<unknown>(`/api/v1/stories/highlights/${highlightId}`, {
        method: 'PATCH',
        body: { [field]: desired },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      });
    } catch (error) {
      if (error instanceof ApiError && [400, 403, 422].includes(error.status))
        return { kind: 'rejected' };
      return { kind: 'review' };
    }
    const summary = exactOwnHighlights([changed], owner)?.[0];
    if (summary?.id !== highlightId || fieldValue(summary, field) !== desired)
      return { kind: 'review' };
    const after = await readOwnHighlight(owner, highlightId);
    if (
      after.kind !== 'ready' ||
      after.owner !== owner ||
      fieldValue(after.value.highlight, field) !== desired ||
      (field === 'coverStoryId' && !after.value.stories.some((row) => row.id === desired))
    )
      return { kind: 'review' };
    let items: StoryHighlightView[] | null = null;
    try {
      const list = await readOwnHighlights(owner);
      if (list.kind === 'ready' && list.owner === owner) items = list.value;
    } catch {
      // Exact current selected field already verified; keep independent list unavailable.
    }
    return { kind: 'confirmed', detail: after.value, items };
  } catch {
    return { kind: 'review' };
  }
}
