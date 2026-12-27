import { canonicalInboxBefore } from './inbox-navigation';
import { exactOwnStory, storyArchiveOwner } from './story-archive-receipt';
import type { StoryHighlightDetail, StoryTrayEntry, StoryView } from './types';
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const handle = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/.test(value) &&
  !/[_.]{2}/.test(value);
const instant = (value: unknown): value is string =>
  typeof value === 'string' && canonicalInboxBefore(value) !== undefined;
const orderKey = (value: string) =>
  value.slice(0, 19) + '.' + value.slice(19, -1).replace(/^\./, '').padEnd(9, '0');
const optionalLabel = (value: unknown) => value == null || typeof value === 'string';
const audience = (value: unknown) =>
  value === 'PUBLIC' || value === 'FOLLOWERS' || value === 'FRIENDS' || value === 'CLOSE_FRIENDS';
/** A tray is the native viewer-specific bounded sample, not a total across all authors. */
export function exactStoryTray(value: unknown, viewer: string): StoryTrayEntry[] | null {
  if (!storyArchiveOwner(viewer) || !Array.isArray(value) || value.length > 600) return null;
  const out: StoryTrayEntry[] = [],
    ids = new Set<string>();
  for (const row of value as unknown[]) {
    if (
      !record(row) ||
      !storyArchiveOwner(row.authorId) ||
      ids.has(row.authorId.toLowerCase()) ||
      !handle(row.authorHandle) ||
      typeof row.authorDisplayName !== 'string' ||
      !count(row.storyCount) ||
      row.storyCount < 1 ||
      row.storyCount > 100 ||
      !count(row.unwatchedCount) ||
      row.unwatchedCount > row.storyCount ||
      !instant(row.newestAt) ||
      row.isSelf !== (row.authorId === viewer) ||
      (row.isSelf && row.unwatchedCount !== 0)
    )
      return null;
    const previous = out.at(-1);
    if (previous && row.isSelf) return null;
    if (previous && !previous.isSelf) {
      if (previous.unwatchedCount === 0 && row.unwatchedCount > 0) return null;
      const previousUnwatched = previous.unwatchedCount > 0;
      const currentUnwatched = row.unwatchedCount > 0;
      if (
        previousUnwatched === currentUnwatched &&
        orderKey(previous.newestAt) < orderKey(row.newestAt)
      )
        return null;
    }
    ids.add(row.authorId.toLowerCase());
    out.push({
      authorId: row.authorId,
      authorHandle: row.authorHandle,
      authorDisplayName: row.authorDisplayName,
      storyCount: row.storyCount,
      unwatchedCount: row.unwatchedCount,
      newestAt: row.newestAt,
      isSelf: row.isSelf,
    });
  }
  return out;
}
/** The native story gate decides who may view content; the client verifies requested identity
 * and the viewer-specific own-only count shape, never inferring access from a story's audience. */
export function exactCurrentStory(
  value: unknown,
  viewer: string,
  selected?: { id?: string; author?: string },
): StoryView | null {
  if (
    !storyArchiveOwner(viewer) ||
    !record(value) ||
    !storyArchiveOwner(value.authorId) ||
    !exactOwnStory(value, value.authorId) ||
    (selected?.id !== undefined && value.id !== selected.id) ||
    (selected?.author !== undefined && value.authorId !== selected.author)
  )
    return null;
  if (
    (value.authorHandle != null && !handle(value.authorHandle)) ||
    !optionalLabel(value.authorDisplayName) ||
    typeof value.viewerHasViewed !== 'boolean' ||
    !count(value.reactionCount) ||
    (value.viewerReaction != null &&
      (typeof value.viewerReaction !== 'string' || !/^[A-Z_]{1,24}$/.test(value.viewerReaction)))
  )
    return null;
  if (
    value.authorId === viewer
      ? !count(value.viewCount) || !value.viewerHasViewed
      : value.viewCount != null
  )
    return null;
  if (value.stickers != null) {
    if (!Array.isArray(value.stickers)) return null;
    const ids = new Set<string>();
    for (const sticker of value.stickers as unknown[]) {
      if (
        !record(sticker) ||
        !storyArchiveOwner(sticker.id) ||
        ids.has(sticker.id) ||
        typeof sticker.kind !== 'string' ||
        !record(sticker.payload) ||
        typeof sticker.positionX !== 'number' ||
        !(sticker.positionX >= 0 && sticker.positionX <= 1) ||
        typeof sticker.positionY !== 'number' ||
        !(sticker.positionY >= 0 && sticker.positionY <= 1)
      )
        return null;
      ids.add(sticker.id);
    }
  }
  return value;
}
export function exactStoryAuthorFrames(
  value: unknown,
  viewer: string,
  author: string,
  ordered = true,
): StoryView[] | null {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    !storyArchiveOwner(viewer) ||
    !storyArchiveOwner(author)
  )
    return null;
  const out: StoryView[] = [],
    ids = new Set<string>();
  for (const row of value as unknown[]) {
    const parsed = exactCurrentStory(row, viewer, { author });
    if (!parsed || ids.has(parsed.id.toLowerCase())) return null;
    const previous = out.at(-1);
    if (
      ordered &&
      previous &&
      (orderKey(previous.createdAt) > orderKey(parsed.createdAt) ||
        (orderKey(previous.createdAt) === orderKey(parsed.createdAt) &&
          previous.id.toLowerCase() >= parsed.id.toLowerCase()))
    )
      return null;
    ids.add(parsed.id.toLowerCase());
    out.push(parsed);
  }
  return out;
}
export function exactCurrentHighlight(
  value: unknown,
  viewer: string,
  id: string,
): StoryHighlightDetail | null {
  if (
    !record(value) ||
    !record(value.highlight) ||
    !storyArchiveOwner(id) ||
    !storyArchiveOwner(value.highlight.ownerId) ||
    value.highlight.id !== id ||
    typeof value.highlight.title !== 'string' ||
    !value.highlight.title.trim() ||
    !count(value.highlight.position) ||
    !count(value.highlight.storyCount) ||
    !instant(value.highlight.createdAt) ||
    !instant(value.highlight.updatedAt)
  )
    return null;
  const header = value.highlight,
    owner = header.ownerId as string;
  if (owner === viewer ? !audience(header.audience) : header.audience != null) return null;
  const stories = exactStoryAuthorFrames(value.stories, viewer, owner, false);
  if (!stories || stories.length !== header.storyCount || (!stories.length && owner !== viewer))
    return null;
  if (
    !stories.length
      ? header.cover != null
      : !record(header.cover) ||
        !stories.some((row) => row.id === (header.cover as Record<string, unknown>).storyId)
  )
    return null;
  return { highlight: header as unknown as StoryHighlightDetail['highlight'], stories };
}
