import { api, ApiError } from '@/lib/api';
import { canonicalInboxBefore, conversationFromInboxHref } from '@/lib/inbox-navigation';
import type { MessageView } from '@/lib/types';

type NextPosition = { kind: 'cursor' | 'legacy'; value: string };
type Position = NextPosition | { kind: 'latest' };
export type HistoryPage =
  | { ok: true; items: MessageView[]; next: NextPosition | null; older: boolean }
  | { ok: false; reason: 'invalid' };

export function isMessageHistoryCursor(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value);
}

export function messageHistoryPosition(before: unknown, cursor: unknown): Position | null {
  if (before !== undefined && cursor !== undefined) return null;
  if (cursor !== undefined)
    return isMessageHistoryCursor(cursor) ? { kind: 'cursor', value: cursor } : null;
  if (before !== undefined) {
    const validated = canonicalInboxBefore(before);
    return validated ? { kind: 'legacy', value: validated } : null;
  }
  return { kind: 'latest' };
}

export function messageHistoryHref(
  conversationId: string,
  inboxBefore: unknown,
  next: NextPosition,
  inboxCursor?: unknown,
): string {
  const href = conversationFromInboxHref(
    conversationId,
    inboxBefore,
    next.kind === 'legacy' ? next.value : undefined,
    inboxCursor,
  );
  if (next.kind === 'legacy') return href;
  return (
    href + (href.includes('?') ? '&' : '?') + new URLSearchParams({ cursor: next.value }).toString()
  );
}

/** New reads follow the signed, server-owned cursor. Only existing legacy bookmarks or an old
 * server's missing first-page route use timestamp paging. Never retry a cursor against another API.
 */
export async function loadMessageHistory(
  conversationId: string,
  before: unknown,
  cursor: unknown,
  limit: number,
): Promise<HistoryPage> {
  const position = messageHistoryPosition(before, cursor);
  if (!position) return { ok: false, reason: 'invalid' };
  async function legacy(): Promise<HistoryPage> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (position?.kind === 'legacy') query.set('before', position.value);
    const items = await api<MessageView[]>(
      `/api/v1/conversations/${conversationId}/messages?${query}`,
    );
    if (!Array.isArray(items)) throw new Error('Could not read message history');
    let next: NextPosition | null = null;
    if (items.length === limit) {
      const timestamp = canonicalInboxBefore(items.at(-1)?.sentAt);
      if (!timestamp) throw new Error('Could not read message history continuation');
      next = { kind: 'legacy', value: timestamp };
    }
    return { ok: true, items, next, older: position?.kind === 'legacy' };
  }
  if (position.kind === 'legacy') return legacy();

  const query = new URLSearchParams({ limit: String(limit) });
  if (position.kind === 'cursor') query.set('cursor', position.value);
  try {
    const page = await api<{ items: MessageView[]; nextCursor: string | null; totalCount: null }>(
      `/api/v1/conversations/${conversationId}/messages/page?${query}`,
    );
    if (
      !Array.isArray(page?.items) ||
      (page.nextCursor !== null && !isMessageHistoryCursor(page.nextCursor)) ||
      (position.kind === 'cursor' && page.nextCursor === position.value)
    ) {
      throw new Error('Could not read message history continuation');
    }
    return {
      ok: true,
      items: page.items,
      next: page.nextCursor === null ? null : { kind: 'cursor', value: page.nextCursor },
      older: position.kind === 'cursor',
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 400 && error.code === 'INVALID_CURSOR') {
      return { ok: false, reason: 'invalid' };
    }
    // A pre-paging server may not expose /page at all. Authorization is still enforced by the
    // legacy endpoint and by the parallel conversation read. Never fall back with a signed token.
    if (error instanceof ApiError && error.status === 404 && position.kind === 'latest')
      return legacy();
    throw error;
  }
}
