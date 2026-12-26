import { isUuid } from '@/lib/validate';
import type { MediaView } from '@/lib/types';

const IMAGE_VARIANTS = ['LARGE', 'MEDIUM', 'SMALL', 'ORIGINAL', 'THUMB'];
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
const HLS_TYPE = 'application/vnd.apple.mpegurl';
const KNOWN_STATUS = new Set(['PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED']);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalText(value: unknown): boolean {
  return value == null || typeof value === 'string';
}
function optionalCount(value: unknown): boolean {
  return value == null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

/** Preserve only validated metadata; malformed rows do not become preview elements. */
export function galleryItem(raw: unknown): MediaView | null {
  const item = record(raw);
  if (
    !item ||
    typeof item.id !== 'string' ||
    !isUuid(item.id) ||
    typeof item.kind !== 'string' ||
    item.kind.trim().length === 0 ||
    typeof item.status !== 'string' ||
    !KNOWN_STATUS.has(item.status) ||
    !optionalText(item.contentType) ||
    !optionalText(item.altText) ||
    !optionalText(item.failureCode) ||
    !optionalCount(item.width) ||
    !optionalCount(item.height) ||
    !optionalCount(item.durationMs) ||
    !Array.isArray(item.renditions) ||
    item.renditions.length > 50
  )
    return null;
  // Each rendition is independently validated before a URL can reach src/href.
  return raw as MediaView;
}

export interface NativeRendition {
  url: string;
  expiresAt: string;
}
function exactRendition(
  raw: unknown,
  mime: ReadonlySet<string>,
  now: number,
): NativeRendition | null {
  const r = record(raw);
  if (
    !r ||
    typeof r.contentType !== 'string' ||
    !mime.has(r.contentType) ||
    typeof r.expiresAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(r.expiresAt) ||
    !(Date.parse(r.expiresAt) > now) ||
    new Date(r.expiresAt).toISOString().slice(0, 19) !== r.expiresAt.slice(0, 19) ||
    typeof r.url !== 'string' ||
    !/^https?:\/\//i.test(r.url) ||
    /["'\\\s]/.test(r.url) ||
    Array.from(r.url).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    return null;
  try {
    const url = new URL(r.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
      return null;
    return { url: r.url, expiresAt: r.expiresAt };
  } catch {
    return null;
  }
}
function select(
  item: MediaView,
  variants: string[],
  mime: ReadonlySet<string>,
  now: number,
): NativeRendition | null {
  for (const variant of variants) {
    const matches = (item.renditions as unknown[]).filter(
      (raw) => record(raw)?.variant === variant,
    );
    if (matches.length !== 1) continue;
    const rendition = exactRendition(matches[0], mime, now);
    if (rendition) return rendition;
  }
  return null;
}
const HLS_TYPES = new Set([HLS_TYPE]);
/** Only supported native IMAGE and VIDEO preview renditions. GIF has its own deliberate original reveal. */
export function currentNonGifRenditions(
  raw: unknown,
  now = Date.now(),
): {
  image: NativeRendition | null;
  stream: NativeRendition | null;
} {
  const empty = { image: null, stream: null };
  const item = galleryItem(raw);
  if (item?.status !== 'READY') return empty;
  if (item.kind === 'IMAGE')
    return { image: select(item, IMAGE_VARIANTS, IMAGE_TYPES, now), stream: null };
  if (item.kind === 'VIDEO')
    return {
      image: select(item, ['POSTER'], IMAGE_TYPES, now),
      stream: select(item, ['HLS'], HLS_TYPES, now),
    };
  return empty;
}
