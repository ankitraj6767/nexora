import { api, ApiError } from '@/lib/api';
import { canonicalInboxBefore, canonicalInboxCursor, inboxReturnHref } from './inbox-navigation';
import type { ConversationView } from '@/lib/types';

type Position = { kind: 'latest' } | { kind: 'legacy' | 'cursor'; value: string };
export type InboxNext = Exclude<Position, { kind: 'latest' }>;
export type InboxPage = {
  items: ConversationView[];
  next: InboxNext | null;
  before?: string;
  cursor?: string;
  older: boolean;
};

export class InvalidInboxCursor extends Error {}

export function inboxPosition(before: unknown, cursor: unknown): Position {
  if (before !== undefined && cursor !== undefined) throw new InvalidInboxCursor();
  if (cursor !== undefined) {
    const value = canonicalInboxCursor(cursor);
    if (!value) throw new InvalidInboxCursor();
    return { kind: 'cursor', value };
  }
  if (before !== undefined) {
    const value = canonicalInboxBefore(before);
    if (!value) throw new InvalidInboxCursor();
    return { kind: 'legacy', value };
  }
  return { kind: 'latest' };
}

export function inboxNextHref(next: InboxNext): string {
  return next.kind === 'cursor'
    ? inboxReturnHref(undefined, next.value)
    : inboxReturnHref(next.value);
}

/** The server owns the viewer-visible activity/keyset and its continuation, even where
 * every returned conversation is an incoming request and therefore filtered by the inbox UI.
 * Timestamp arrays are only for existing bookmarks or an old server without /page.
 */
export async function loadInboxPage(
  before: unknown,
  cursor: unknown,
  limit: number,
): Promise<InboxPage> {
  const position = inboxPosition(before, cursor);
  async function legacy(): Promise<InboxPage> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (position.kind === 'legacy') query.set('before', position.value);
    const items = await api<ConversationView[]>(`/api/v1/conversations?${query}`);
    if (!Array.isArray(items)) throw new Error('Could not read inbox');
    const timestamp =
      items.length === limit ? canonicalInboxBefore(items.at(-1)?.lastMessageAt) : undefined;
    return {
      items,
      next: timestamp ? { kind: 'legacy', value: timestamp } : null,
      before: position.kind === 'legacy' ? position.value : undefined,
      older: position.kind === 'legacy',
    };
  }
  if (position.kind === 'legacy') return legacy();
  const query = new URLSearchParams({ limit: String(limit) });
  if (position.kind === 'cursor') query.set('cursor', position.value);
  try {
    const page = await api<{
      items: ConversationView[];
      nextCursor: string | null;
      totalCount: null;
    }>(`/api/v1/conversations/page?${query}`);
    if (
      !Array.isArray(page?.items) ||
      (page.nextCursor !== null && !canonicalInboxCursor(page.nextCursor)) ||
      (position.kind === 'cursor' && page.nextCursor === position.value)
    )
      throw new Error('Could not read inbox continuation');
    return {
      items: page.items,
      next: page.nextCursor === null ? null : { kind: 'cursor', value: page.nextCursor },
      cursor: position.kind === 'cursor' ? position.value : undefined,
      older: position.kind === 'cursor',
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 400 && error.code === 'INVALID_CURSOR')
      throw new InvalidInboxCursor();
    // Never use a legacy array to restart a signed page, even if the route is absent.
    if (error instanceof ApiError && error.status === 404 && position.kind === 'latest')
      return legacy();
    throw error;
  }
}
