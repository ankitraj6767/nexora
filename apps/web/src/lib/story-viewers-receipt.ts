import { canonicalInboxBefore } from './inbox-navigation';
import { storyArchiveCursor, storyArchiveOwner } from './story-archive-receipt';

export type StoryViewerRow = {
  userId: string;
  handle?: string;
  displayName?: string;
  viewedAt: string;
  completed: boolean;
};
export type StoryViewersPage = { items: StoryViewerRow[]; nextCursor: string | null };
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const handle = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/.test(value) &&
  !/[_.]{2}/.test(value);
const orderKey = (instant: string) =>
  instant.slice(0, 19) + '.' + instant.slice(19, -1).replace(/^\./, '').padEnd(9, '0');
function precedes(a: StoryViewerRow, b: StoryViewerRow): boolean {
  return (
    orderKey(a.viewedAt) > orderKey(b.viewedAt) ||
    (orderKey(a.viewedAt) === orderKey(b.viewedAt) &&
      a.userId.toLowerCase() > b.userId.toLowerCase())
  );
}
export function exactStoryViewers(
  value: unknown,
  owner: string,
  cursor?: string,
): StoryViewersPage | null {
  if (
    !storyArchiveOwner(owner) ||
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > 50 ||
    value.totalCount !== null ||
    (value.nextCursor !== null &&
      (!storyArchiveCursor(value.nextCursor) || value.nextCursor === cursor))
  )
    return null;
  const rows: StoryViewerRow[] = [];
  const ids = new Set<string>();
  for (const row of value.items as unknown[]) {
    if (
      !record(row) ||
      !storyArchiveOwner(row.userId) ||
      row.userId.toLowerCase() === owner.toLowerCase() ||
      ids.has(row.userId.toLowerCase()) ||
      typeof row.completed !== 'boolean' ||
      typeof row.viewedAt !== 'string' ||
      !canonicalInboxBefore(row.viewedAt) ||
      (row.handle != null && !handle(row.handle)) ||
      (row.displayName != null && typeof row.displayName !== 'string')
    )
      return null;
    const projected: StoryViewerRow = {
      userId: row.userId,
      ...(row.handle ? { handle: row.handle } : {}),
      ...(row.displayName ? { displayName: row.displayName } : {}),
      viewedAt: row.viewedAt,
      completed: row.completed,
    };
    const previous = rows.at(-1);
    if (previous && !precedes(previous, projected)) return null;
    rows.push(projected);
    ids.add(row.userId.toLowerCase());
  }
  return { items: rows, nextCursor: value.nextCursor };
}
export function appendStoryViewers(
  previous: StoryViewerRow[],
  next: StoryViewerRow[],
): StoryViewerRow[] | null {
  const ids = new Set(previous.map((row) => row.userId.toLowerCase()));
  if (next.some((row) => ids.has(row.userId.toLowerCase()))) return null;
  const last = previous.at(-1),
    first = next[0];
  if (last && first && !precedes(last, first)) return null;
  return [...previous, ...next];
}
