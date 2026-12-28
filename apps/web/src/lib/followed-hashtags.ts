import { api, ApiError } from './api';
import { normaliseTag } from './hashtags';
import { canonicalInboxBefore } from './inbox-navigation';
import { currentTagViewer, tagReadScope, tagViewer } from './tag-page';

import { ownTagCursor } from './followed-tag-navigation';

const LIMIT = 20;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export type FollowedTag = { tag: string; followedAt: string };
export type FollowedTagPage = { items: FollowedTag[]; nextCursor: string | null };
export type FollowedTagSelection = FollowedTag & { viewerId: string; cursor?: string };
export function exactFollowedTagPage(value: unknown, cursor?: string): FollowedTagPage | null {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > LIMIT ||
    value.totalCount !== null
  )
    return null;
  const next = value.nextCursor === null ? null : ownTagCursor(value.nextCursor);
  if (next === undefined || next === cursor) return null;
  const items: FollowedTag[] = [],
    seen = new Set<string>();
  for (const row of value.items as unknown[]) {
    if (
      !record(row) ||
      typeof row.tag !== 'string' ||
      normaliseTag(row.tag) !== row.tag ||
      seen.has(row.tag) ||
      !canonicalInboxBefore(row.followedAt) ||
      typeof row.followedAt !== 'string'
    )
      return null;
    seen.add(row.tag);
    items.push({ tag: row.tag, followedAt: row.followedAt });
  }
  return { items, nextCursor: next };
}
export type FollowedTagRead =
  | { kind: 'ready'; viewerId: string; cursor?: string; page: FollowedTagPage }
  | { kind: 'unavailable' | 'invalid-cursor' };
export async function readFollowedHashtags(
  viewerId: unknown,
  requestedCursor: unknown,
): Promise<FollowedTagRead> {
  if (!tagViewer(viewerId)) return { kind: 'unavailable' };
  const cursor = ownTagCursor(requestedCursor);
  if (requestedCursor !== undefined && !cursor) return { kind: 'invalid-cursor' };
  if (!(await currentTagViewer(viewerId))) return { kind: 'unavailable' };
  try {
    const query = new URLSearchParams({ limit: String(LIMIT), ...(cursor ? { cursor } : {}) });
    const page = exactFollowedTagPage(
      await api<unknown>(`/api/v1/users/me/hashtags?${query}`, tagReadScope),
      cursor,
    );
    return page ? { kind: 'ready', viewerId, cursor, page } : { kind: 'unavailable' };
  } catch (error) {
    return {
      kind:
        error instanceof ApiError && error.status === 400 && error.code === 'INVALID_CURSOR'
          ? 'invalid-cursor'
          : 'unavailable',
    };
  }
}

/** Bound the selected operation to its actual originating, currently authorized own row.
 *  Do not scan beyond the page or infer ownership from an unavailable public tag header. */
export async function currentFollowedTag(selection: FollowedTagSelection): Promise<boolean> {
  if (
    !selection ||
    !tagViewer(selection.viewerId) ||
    typeof selection.tag !== 'string' ||
    normaliseTag(selection.tag) !== selection.tag ||
    !canonicalInboxBefore(selection.followedAt)
  )
    return false;
  const read = await readFollowedHashtags(selection.viewerId, selection.cursor);
  return (
    read.kind === 'ready' &&
    read.page.items.some(
      (row) => row.tag === selection.tag && row.followedAt === selection.followedAt,
    )
  );
}
