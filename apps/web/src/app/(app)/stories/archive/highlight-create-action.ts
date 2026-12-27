'use server';
import { api, ApiError } from '@/lib/api';
import { exactOwnHighlights, storyArchiveOwner } from '@/lib/story-archive-receipt';
import type { Audience, StoryHighlightView } from '@/lib/types';
import { readOwnHighlight, readOwnHighlights } from './story-archive-reads';

type Receipt =
  | { kind: 'confirmed'; highlight: StoryHighlightView; items: StoryHighlightView[] | null }
  | { kind: 'rejected' | 'unconfirmed' | 'retired' };
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;

/** An add-to-profile write is confirmed only by native201 and independent exact current own
 * membership readback. Summary count alone never proves which stories were attached. */
export async function createOwnHighlight(input: {
  owner: string;
  title: string;
  audience: Audience;
  storyIds: string[];
}): Promise<Receipt> {
  if (typeof input !== 'object' || input === null) return { kind: 'rejected' };
  if (!storyArchiveOwner(input.owner)) return { kind: 'retired' };
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (
    !title ||
    title.length > 40 ||
    Array.from(title).some((character) => {
      const code = character.codePointAt(0) ?? -1;
      return (code >= 0 && code <= 31) || (code >= 127 && code <= 159);
    }) ||
    !['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'].includes(input.audience) ||
    !Array.isArray(input.storyIds) ||
    input.storyIds.length < 1 ||
    input.storyIds.length > 100 ||
    !input.storyIds.every(storyArchiveOwner) ||
    new Set(input.storyIds).size !== input.storyIds.length
  )
    return { kind: 'rejected' };
  const owner = input.owner,
    storyIds = [...input.storyIds],
    audience = input.audience;
  try {
    const me = await api<{ userId?: unknown }>('/api/v1/users/me', readScope);
    if (me?.userId !== owner) return { kind: 'retired' };
  } catch {
    return { kind: 'retired' };
  }
  let summary: StoryHighlightView | undefined;
  try {
    const created = await api<unknown>('/api/v1/stories/highlights', {
      method: 'POST',
      body: { title, audience, storyIds },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
    summary = exactOwnHighlights([created], owner)?.[0];
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 422].includes(error.status))
      return { kind: 'rejected' };
    return { kind: 'unconfirmed' };
  }
  if (
    summary?.title !== title ||
    summary.audience !== audience ||
    summary.storyCount !== storyIds.length ||
    summary.cover?.storyId !== storyIds[0]
  )
    return { kind: 'unconfirmed' };
  try {
    const detail = await readOwnHighlight(owner, summary.id);
    if (detail.kind !== 'ready' || detail.owner !== owner) return { kind: 'unconfirmed' };
    const current = detail.value.highlight;
    if (
      current.id !== summary.id ||
      current.title !== title ||
      current.audience !== audience ||
      current.storyCount !== storyIds.length ||
      current.cover?.storyId !== storyIds[0] ||
      !storyIds.every((id, index) => detail.value.stories[index]?.id === id) ||
      detail.value.stories.length !== storyIds.length
    )
      return { kind: 'unconfirmed' };
    // The write and exact membership are already confirmed. A separate list outage does
    // not undo that receipt, nor may the UI invent a complete list by appending one row.
    let items: StoryHighlightView[] | null = null;
    try {
      const list = await readOwnHighlights(owner);
      if (list.kind === 'ready' && list.owner === owner) items = list.value;
    } catch {
      // Independent current list unavailable: preserve the actual mutation receipt only.
    }
    return { kind: 'confirmed', highlight: current, items };
  } catch {
    return { kind: 'unconfirmed' };
  }
}
