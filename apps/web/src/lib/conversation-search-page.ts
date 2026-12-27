import { api, ApiError } from '@/lib/api';
import { canonicalInboxBefore, canonicalInboxCursor } from '@/lib/inbox-navigation';
import type { ConversationView } from '@/lib/types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const CONVERSATION_QUERY_MAX = 200;
export const CONVERSATION_SEARCH_LIMIT = 20;

// Java String.strip() uses Character.isWhitespace, not ECMAScript trim. Keep the native
// scope unchanged (notably NBSP is not stripped); the server alone performs case folding.
function javaWhitespace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x20) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x2006) ||
    (code >= 0x2008 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}
function stripNativeWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && javaWhitespace(value.charCodeAt(start))) start++;
  while (end > start && javaWhitespace(value.charCodeAt(end - 1))) end--;
  return value.slice(start, end);
}

type SearchPosition =
  | { kind: 'idle'; query: '' }
  | { kind: 'invalid'; query: string; reason: 'query' | 'cursor' }
  | { kind: 'search'; query: string; cursor?: string };

export function conversationSearchPosition(rawQuery: unknown, rawCursor: unknown): SearchPosition {
  if (rawQuery !== undefined && typeof rawQuery !== 'string')
    return { kind: 'invalid', query: '', reason: 'query' };
  const query = typeof rawQuery === 'string' ? stripNativeWhitespace(rawQuery) : '';
  if (Array.from(query).length > CONVERSATION_QUERY_MAX)
    return { kind: 'invalid', query, reason: 'query' };
  if (rawCursor !== undefined) {
    const cursor = canonicalInboxCursor(rawCursor);
    return query && cursor
      ? { kind: 'search', query, cursor }
      : { kind: 'invalid', query, reason: 'cursor' };
  }
  return query ? { kind: 'search', query } : { kind: 'idle', query: '' };
}

export function conversationFindHref(query: string, cursor?: string): string {
  const params = new URLSearchParams({ q: query });
  if (cursor) params.set('cursor', cursor);
  return `/messages/conversations?${params}`;
}

type RecordValue = Record<string, unknown>;
function record(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function conversationSearchOwner(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function optionalText(value: unknown): boolean {
  return value === undefined || value === null || typeof value === 'string';
}
function optionalInstant(value: unknown): boolean {
  return value === undefined || value === null || canonicalInboxBefore(value) !== undefined;
}

/** Validate fields that actually render in the current inbox row. The authenticated endpoint
 * proves active caller membership; its 16-member render sample can omit the caller. */
export function validConversationSearchRow(
  value: unknown,
  owner: string,
): value is ConversationView {
  if (
    !record(value) ||
    !conversationSearchOwner(value.id) ||
    (value.type !== 'DIRECT' && value.type !== 'GROUP') ||
    !optionalText(value.title) ||
    !Array.isArray(value.participants) ||
    value.participants.length > 16 ||
    typeof value.unreadCount !== 'number' ||
    !Number.isSafeInteger(value.unreadCount) ||
    value.unreadCount < 0 ||
    value.unreadCount > 99 ||
    typeof value.unreadCapped !== 'boolean' ||
    typeof value.muted !== 'boolean' ||
    typeof value.ownRole !== 'string' ||
    !['MEMBER', 'ADMIN'].includes(value.ownRole) ||
    typeof value.notificationLevel !== 'string' ||
    !['ALL', 'MENTIONS', 'NONE'].includes(value.notificationLevel) ||
    !canonicalInboxBefore(value.createdAt) ||
    !optionalInstant(value.lastMessageAt)
  )
    return false;

  const participantIds = new Set<string>();
  for (const participant of value.participants as unknown[]) {
    if (
      !record(participant) ||
      !conversationSearchOwner(participant.userId) ||
      participantIds.has(participant.userId) ||
      !optionalText(participant.displayName) ||
      !optionalText(participant.handle) ||
      typeof participant.admin !== 'boolean' ||
      typeof participant.left !== 'boolean' ||
      !canonicalInboxBefore(participant.joinedAt) ||
      (participant.userId === owner && participant.left)
    )
      return false;
    participantIds.add(participant.userId);
  }
  if (value.request !== undefined && value.request !== null) {
    const request = value.request;
    if (
      !record(request) ||
      !conversationSearchOwner(request.requestId) ||
      typeof request.incoming !== 'boolean' ||
      typeof request.state !== 'string' ||
      !['PENDING', 'ACCEPTED', 'DECLINED'].includes(request.state) ||
      (request.incoming && request.state !== 'ACCEPTED')
    )
      return false;
  }
  if (value.lastMessage !== undefined && value.lastMessage !== null) {
    const last = value.lastMessage;
    if (
      !record(last) ||
      !conversationSearchOwner(last.id) ||
      last.conversationId !== value.id ||
      !conversationSearchOwner(last.senderId) ||
      typeof last.kind !== 'string' ||
      typeof last.deletedForEveryone !== 'boolean' ||
      !optionalText(last.body) ||
      !canonicalInboxBefore(last.sentAt)
    )
      return false;
  }
  return true;
}

export type ConversationSearchResult =
  | { kind: 'page'; items: ConversationView[]; nextCursor: string | null }
  | { kind: 'invalid-cursor' | 'invalid-query' | 'unavailable' | 'rate-limited' };

export async function loadConversationSearch(
  owner: string,
  position: Extract<SearchPosition, { kind: 'search' }>,
): Promise<ConversationSearchResult> {
  if (!conversationSearchOwner(owner)) return { kind: 'unavailable' };
  const params = new URLSearchParams({
    q: position.query,
    limit: String(CONVERSATION_SEARCH_LIMIT),
  });
  if (position.cursor) params.set('cursor', position.cursor);
  try {
    const page = await api<unknown>(`/api/v1/conversations/search?${params}`, {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (
      !record(page) ||
      page.totalCount !== null ||
      !Array.isArray(page.items) ||
      page.items.length > CONVERSATION_SEARCH_LIMIT ||
      (page.nextCursor !== null &&
        (!canonicalInboxCursor(page.nextCursor) || page.nextCursor === position.cursor)) ||
      !page.items.every((item: unknown) => validConversationSearchRow(item, owner))
    )
      return { kind: 'unavailable' };
    const items = page.items;
    if (new Set(items.map((item) => item.id)).size !== items.length) return { kind: 'unavailable' };
    return { kind: 'page', items, nextCursor: page.nextCursor as string | null };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 400 && error.code === 'INVALID_CURSOR')
        return { kind: 'invalid-cursor' };
      if (error.status === 400 && error.code === 'VALIDATION_FAILED')
        return { kind: 'invalid-query' };
      if (error.status === 429) return { kind: 'rate-limited' };
    }
    return { kind: 'unavailable' };
  }
}
