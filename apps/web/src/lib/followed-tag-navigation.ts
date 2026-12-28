export const FOLLOWED_TAGS_HREF = '/settings/followed-hashtags';
/** Own followed positions can contain a larger Unicode tag boundary. Never decode or interpret them. */
export function ownTagCursor(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(value) ? value : undefined;
}
export function followedTagHref(cursor?: string): string {
  return cursor ? `${FOLLOWED_TAGS_HREF}?${new URLSearchParams({ cursor })}` : FOLLOWED_TAGS_HREF;
}
