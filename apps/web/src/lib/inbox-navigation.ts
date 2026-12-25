const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/** The list emits Java Instant timestamps. Validate calendar values without truncating their fraction. */
export function canonicalInboxBefore(value: unknown): string | undefined {
  if (typeof value !== 'string' || !UTC_INSTANT.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
    ? value
    : undefined;
}

export function canonicalInboxCursor(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value) ? value : undefined;
}

/** A return position is a validated timestamp or opaque signed inbox cursor, not a caller-supplied path. */
export function inboxReturnHref(inboxBefore: unknown, inboxCursor?: unknown): string {
  if (inboxBefore !== undefined && inboxCursor !== undefined) return '/messages';
  const signed = canonicalInboxCursor(inboxCursor);
  if (signed) return `/messages?cursor=${encodeURIComponent(signed)}`;
  const before = canonicalInboxBefore(inboxBefore);
  return before ? `/messages?before=${encodeURIComponent(before)}` : '/messages';
}

/** The conversation's own history cursor is independent of its originating inbox cursor. */
export function conversationFromInboxHref(
  conversationId: string,
  inboxBefore: unknown,
  messageBefore?: string,
  inboxCursor?: unknown,
): string {
  const query = new URLSearchParams();
  if (messageBefore) query.set('before', messageBefore);
  if (inboxBefore === undefined || inboxCursor === undefined) {
    const before = canonicalInboxBefore(inboxBefore);
    const signed = canonicalInboxCursor(inboxCursor);
    if (before) query.set('inboxBefore', before);
    if (signed) query.set('inboxCursor', signed);
  }
  return `/messages/${encodeURIComponent(conversationId)}${query.size ? `?${query}` : ''}`;
}
