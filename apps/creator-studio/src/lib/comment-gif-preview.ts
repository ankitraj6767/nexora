const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type CommentGifPreview =
  | { status: 'available'; url: string; expiresAt: string; altText?: string }
  | { status: 'unavailable' };
const unavailable = { status: 'unavailable' } as const;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
export function liveGifExpiry(raw: unknown, now = Date.now()): raw is string {
  return (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
    Date.parse(raw) > now &&
    new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19)
  );
}
function nativeUrl(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    /["'\\\s]/.test(value) ||
    Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    return false;
  try {
    const url = new URL(value);
    return (
      ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.hash
    );
  } catch {
    return false;
  }
}
/** Only the already-authorized CommentView original is animated; scaled renditions are still images. */
export function checkedCommentGif(
  gif: unknown,
  gifUnavailable: unknown,
  collapsed = false,
  now = Date.now(),
): CommentGifPreview | undefined {
  if (collapsed) return undefined;
  if (gifUnavailable === true) return unavailable;
  if (gifUnavailable != null || gif == null)
    return gifUnavailable != null ? unavailable : undefined;
  const media = object(gif);
  if (
    !media ||
    typeof media.id !== 'string' ||
    !UUID.test(media.id) ||
    media.kind !== 'GIF' ||
    media.status !== 'READY' ||
    media.contentType !== 'image/gif' ||
    (media.altText != null && typeof media.altText !== 'string') ||
    !Array.isArray(media.renditions) ||
    media.renditions.length > 10
  )
    return unavailable;
  const originals = (media.renditions as unknown[])
    .map(object)
    .filter((r) => r?.variant === 'ORIGINAL');
  if (originals.length !== 1) return unavailable;
  const original = originals[0];
  if (
    original?.contentType !== 'image/gif' ||
    !liveGifExpiry(original.expiresAt, now) ||
    !nativeUrl(original.url)
  )
    return unavailable;
  return {
    status: 'available',
    url: original.url,
    expiresAt: original.expiresAt,
    ...(typeof media.altText === 'string' ? { altText: media.altText } : {}),
  };
}
