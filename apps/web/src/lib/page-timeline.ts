import { api, ApiError } from './api';
import type { PageView, PostView } from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
export type PageTimelineNext = { kind: 'legacy' | 'cursor'; value: string };
type Position = { kind: 'latest' } | PageTimelineNext;
export type PageTimeline = {
  items: PostView[];
  next: PageTimelineNext | null;
  older: boolean;
  legacy: boolean;
};
export class InvalidPageTimelineCursor extends Error {}
function timestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !UTC_INSTANT.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
    ? value
    : undefined;
}
function signed(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value) ? value : undefined;
}
export function pageTimelinePosition(before: unknown, cursor: unknown): Position {
  if (before !== undefined && cursor !== undefined) throw new InvalidPageTimelineCursor();
  if (cursor !== undefined) {
    const value = signed(cursor);
    if (!value) throw new InvalidPageTimelineCursor();
    return { kind: 'cursor', value };
  }
  if (before !== undefined) {
    const value = timestamp(before);
    if (!value) throw new InvalidPageTimelineCursor();
    return { kind: 'legacy', value };
  }
  return { kind: 'latest' };
}
export function pageTimelineHref(pageId: string, next?: PageTimelineNext): string {
  const base = `/pages/${encodeURIComponent(pageId)}`;
  if (!next) return base;
  return `${base}?${next.kind === 'legacy' ? 'before' : 'cursor'}=${encodeURIComponent(next.value)}`;
}
function exactPageRows(value: unknown, pageId: string, limit: number): PostView[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error('Page timeline unavailable');
  const ids = new Set<string>();
  for (const item of value as PostView[]) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !UUID.test(item.id) ||
      ids.has(item.id) ||
      item.authorId != null ||
      item.authorPage?.pageId !== pageId ||
      item.audience !== 'PUBLIC' ||
      !timestamp(item.createdAt)
    )
      throw new Error('Page timeline unavailable');
    ids.add(item.id);
  }
  return value as PostView[];
}

/** The published page's native signed cursor is authoritative, including empty/short continuation.
 * A timestamp-only legacy link remains supported only when explicitly requested. No signed
 * failure (including a missing route) falls back to a broader or different timeline. */
export async function loadPageTimeline(
  page: Pick<PageView, 'id' | 'state'>,
  anonymous: boolean,
  before: unknown,
  cursor: unknown,
  limit = 20,
): Promise<PageTimeline> {
  const position = pageTimelinePosition(before, cursor);
  if (!UUID.test(page.id) || page.state !== 'PUBLISHED')
    throw new Error('Page timeline unavailable');
  const query = new URLSearchParams({ limit: String(limit) });
  const read = { anonymous, expectedStatus: 200, rejectRedirect: true } as const;
  if (position.kind === 'legacy') {
    query.set('before', position.value);
    const items = exactPageRows(
      await api<PostView[]>(`/api/v1/posts/page/${page.id}?${query}`, read),
      page.id,
      limit,
    );
    const older = items.length === limit ? timestamp(items.at(-1)?.createdAt) : undefined;
    if (older === position.value) throw new Error('Page timeline unavailable');
    return {
      items,
      next: older ? { kind: 'legacy', value: older } : null,
      older: true,
      legacy: true,
    };
  }
  if (position.kind === 'cursor') query.set('cursor', position.value);
  try {
    const result = await api<{ items: PostView[]; nextCursor: string | null; totalCount: null }>(
      `/api/v1/posts/page/${page.id}/page?${query}`,
      read,
    );
    if (
      result?.totalCount !== null ||
      (result.nextCursor !== null && !signed(result.nextCursor)) ||
      (position.kind === 'cursor' && result.nextCursor === position.value)
    )
      throw new Error('Page timeline unavailable');
    return {
      items: exactPageRows(result.items, page.id, limit),
      next: result.nextCursor === null ? null : { kind: 'cursor', value: result.nextCursor },
      older: position.kind === 'cursor',
      legacy: false,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 400 && error.code === 'INVALID_CURSOR')
      throw new InvalidPageTimelineCursor();
    throw error;
  }
}
