const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/** The list emits Java Instant timestamps. Validate calendar values without truncating their fraction. */
export function canonicalInboxBefore(value: unknown): string | undefined {
  if (typeof value !== 'string' || !UTC_INSTANT.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
    ? value
    : undefined;
}

/** A return position is a timestamp only, never a destination supplied by a caller. */
export function inboxReturnHref(inboxBefore: unknown): string {
  const cursor = canonicalInboxBefore(inboxBefore);
  return cursor ? `/messages?before=${encodeURIComponent(cursor)}` : '/messages';
}

/** The conversation's own history cursor is independent of its originating inbox cursor. */
export function conversationFromInboxHref(
  conversationId: string,
  inboxBefore: unknown,
  messageBefore?: string,
): string {
  const query = new URLSearchParams();
  if (messageBefore) query.set('before', messageBefore);
  const cursor = canonicalInboxBefore(inboxBefore);
  if (cursor) query.set('inboxBefore', cursor);
  return `/messages/${encodeURIComponent(conversationId)}${query.size ? `?${query}` : ''}`;
}
