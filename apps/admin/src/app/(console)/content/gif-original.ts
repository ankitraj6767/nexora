import { isUuid } from '@/lib/validate';
function record(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function futureInstant(raw: unknown, now: number): boolean {
  return (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
    Date.parse(raw) > now &&
    new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19)
  );
}
/** Native audited media projection only; a flattened thumbnail never stands in for animation. */
export function currentGifOriginal(raw: unknown, now = Date.now()): string | null {
  const item = record(raw);
  if (
    !item ||
    typeof item.id !== 'string' ||
    !isUuid(item.id) ||
    item.kind !== 'GIF' ||
    item.status !== 'READY' ||
    item.contentType !== 'image/gif' ||
    (item.altText != null && typeof item.altText !== 'string') ||
    !Array.isArray(item.renditions) ||
    item.renditions.length > 10
  )
    return null;
  const originals = (item.renditions as unknown[])
    .map(record)
    .filter((r) => r?.variant === 'ORIGINAL');
  if (originals.length !== 1) return null;
  const rendition = originals[0];
  if (
    rendition?.contentType !== 'image/gif' ||
    !futureInstant(rendition.expiresAt, now) ||
    typeof rendition.url !== 'string' ||
    /["'\\\s]/.test(rendition.url) ||
    Array.from(rendition.url).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    return null;
  try {
    const url = new URL(rendition.url);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash
      ? rendition.url
      : null;
  } catch {
    return null;
  }
}
