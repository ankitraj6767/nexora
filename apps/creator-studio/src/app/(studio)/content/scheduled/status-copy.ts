const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function canonicalScheduledPostId(postId: string): string | null {
  return UUID.test(postId) ? postId.toLowerCase() : null;
}

export function scheduledStatusHref(postId: string): string | null {
  const id = canonicalScheduledPostId(postId);
  return id ? `/content/scheduled/${id}/status` : null;
}
