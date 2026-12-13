const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function canonicalScheduledPostId(postId: unknown): string | null {
  return typeof postId === 'string' && postId.length === 36 && UUID.test(postId)
    ? postId.toLowerCase()
    : null;
}

export function scheduledStatusHref(postId: string, cursor?: string): string | null {
  const id = canonicalScheduledPostId(postId);
  if (!id) return null;

  const params = new URLSearchParams({ status: id });
  if (typeof cursor === 'string' && cursor) params.set('cursor', cursor);
  return `/scheduled?${params.toString()}`;
}

export function scheduledListHref(cursor?: string): string {
  return typeof cursor === 'string' && cursor
    ? `/scheduled?cursor=${encodeURIComponent(cursor)}`
    : '/scheduled';
}
