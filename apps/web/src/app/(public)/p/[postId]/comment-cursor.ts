/** The native cursor is opaque; never infer exhaustion from row count. */
export function commentCursor(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(value);
}
export function commentPagePath(
  postId: string,
  sort: string,
  limit: number,
  cursor?: string,
  showMuted = false,
) {
  const query = new URLSearchParams({ limit: String(limit), sort });
  if (cursor) query.set('cursor', cursor);
  if (showMuted) query.set('showMuted', 'true');
  return `/api/v1/posts/${postId}/comments?${query}`;
}
export function readCommentCursor(headers: Headers, current?: string): string | undefined {
  const next = headers.get('X-Next-Cursor');
  if (next === null) return undefined;
  if (!commentCursor(next) || next === current) throw Error('Invalid comment continuation');
  return next;
}
