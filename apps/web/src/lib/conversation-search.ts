import type { ConversationView } from './types';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function messageSearchConversationId(value: unknown): string | undefined {
  return typeof value === 'string' && ID.test(value) ? value.toLowerCase() : undefined;
}

export function canSearchConversation(
  view: Pick<ConversationView, 'id' | 'request'> | null | undefined,
  id: string,
): boolean {
  if (view?.id !== id) return false;
  const request = view.request;
  // Outgoing first contact looks the same to its sender before and after acceptance.
  // Only an inbound request the viewer has not accepted is not a searchable conversation.
  return (
    request == null ||
    (typeof request.incoming === 'boolean' && (!request.incoming || request.state === 'ACCEPTED'))
  );
}

export function conversationSearchHref(id: string, query?: string, cursor?: string): string {
  const params = new URLSearchParams({ conversationId: id });
  if (query) params.set('q', query);
  if (cursor) params.set('cursor', cursor);
  return `/messages/search?${params}`;
}
