import type { StoryHighlightDetail, StoryHighlightView, StoryView } from './types';
import { canonicalInboxBefore } from './inbox-navigation';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const storyArchiveOwner = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const storyArchiveCursor = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(value);
const kind = (value: unknown) => value === 'TEXT' || value === 'PHOTO' || value === 'VIDEO';
const audience = (value: unknown) =>
  value === 'PUBLIC' || value === 'FOLLOWERS' || value === 'FRIENDS' || value === 'CLOSE_FRIENDS';
const ownInstant = (value: unknown): value is string => canonicalInboxBefore(value) !== undefined;
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const orderKey = (instant: string) =>
  instant.slice(0, 19) + '.' + instant.slice(19, -1).replace(/^\./, '').padEnd(9, '0');
function safeOptionalMedia(value: unknown) {
  return (
    value == null ||
    (record(value) &&
      (value.renditions == null ||
        (Array.isArray(value.renditions) &&
          (value.renditions as unknown[]).every(
            (row) => record(row) && typeof row.variant === 'string' && typeof row.url === 'string',
          ))))
  );
}
export function exactOwnStory(value: unknown, owner: string): value is StoryView {
  return (
    record(value) &&
    storyArchiveOwner(value.id) &&
    value.authorId === owner &&
    kind(value.kind) &&
    audience(value.audience) &&
    ownInstant(value.createdAt) &&
    ownInstant(value.expiresAt) &&
    (value.archivedAt == null || ownInstant(value.archivedAt)) &&
    (value.textBody == null || typeof value.textBody === 'string') &&
    (value.background == null || typeof value.background === 'string') &&
    safeOptionalMedia(value.media)
  );
}
export type OwnStoryArchivePage = { items: StoryView[]; nextCursor: string | null };
export function exactOwnStoryArchive(
  value: unknown,
  owner: string,
  requestedCursor?: string,
): OwnStoryArchivePage | null {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > 30 ||
    (value.nextCursor !== null &&
      (!storyArchiveCursor(value.nextCursor) || value.nextCursor === requestedCursor)) ||
    value.totalCount !== null
  )
    return null;
  const rows: StoryView[] = [];
  const ids = new Set<string>();
  for (const row of value.items as unknown[]) {
    if (!exactOwnStory(row, owner) || ids.has(row.id)) return null;
    const previous = rows.at(-1);
    if (
      previous &&
      (orderKey(previous.createdAt) < orderKey(row.createdAt) ||
        (orderKey(previous.createdAt) === orderKey(row.createdAt) &&
          previous.id.toLowerCase() <= row.id.toLowerCase()))
    )
      return null;
    ids.add(row.id);
    rows.push(row);
  }
  return { items: rows, nextCursor: value.nextCursor };
}
export function appendOwnStoryArchive(
  previous: StoryView[],
  next: StoryView[],
): StoryView[] | null {
  const seen = new Set(previous.map((row) => row.id));
  const last = previous.at(-1),
    first = next[0];
  if (
    last &&
    first &&
    (orderKey(last.createdAt) < orderKey(first.createdAt) ||
      (orderKey(last.createdAt) === orderKey(first.createdAt) &&
        last.id.toLowerCase() <= first.id.toLowerCase()))
  )
    return null;
  if (next.some((row) => seen.has(row.id))) return null;
  return [...previous, ...next];
}
function exactOwnHighlight(value: unknown, owner: string): value is StoryHighlightView {
  if (
    !record(value) ||
    !storyArchiveOwner(value.id) ||
    value.ownerId !== owner ||
    typeof value.title !== 'string' ||
    !value.title.trim() ||
    !audience(value.audience) ||
    !count(value.position) ||
    !count(value.storyCount) ||
    value.storyCount > 100 ||
    !ownInstant(value.createdAt) ||
    !ownInstant(value.updatedAt)
  )
    return false;
  if (value.cover == null) return true;
  return (
    record(value.cover) &&
    storyArchiveOwner(value.cover.storyId) &&
    kind(value.cover.kind) &&
    (value.cover.background == null || typeof value.cover.background === 'string') &&
    safeOptionalMedia(value.cover.media)
  );
}
export function exactOwnHighlights(value: unknown, owner: string): StoryHighlightView[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const rows: StoryHighlightView[] = [],
    ids = new Set<string>();
  for (const row of value as unknown[]) {
    if (
      !exactOwnHighlight(row, owner) ||
      ids.has(row.id) ||
      (rows.at(-1)?.position ?? -1) >= row.position
    )
      return null;
    ids.add(row.id);
    rows.push(row);
  }
  return rows;
}
export function exactOwnHighlightDetail(
  value: unknown,
  owner: string,
  id: string,
): StoryHighlightDetail | null {
  if (
    !record(value) ||
    !exactOwnHighlight(value.highlight, owner) ||
    value.highlight.id !== id ||
    !Array.isArray(value.stories) ||
    value.stories.length > 100 ||
    value.stories.length !== value.highlight.storyCount
  )
    return null;
  const rows: StoryView[] = [],
    ids = new Set<string>();
  for (const row of value.stories as unknown[]) {
    if (!exactOwnStory(row, owner) || ids.has(row.id)) return null;
    ids.add(row.id);
    rows.push(row);
  }
  if (value.highlight.cover && !ids.has(value.highlight.cover.storyId)) return null;
  return { highlight: value.highlight, stories: rows };
}
