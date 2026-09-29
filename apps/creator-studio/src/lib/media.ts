import type { MediaRendition } from './types';

/**
 * Picking a rendition for a slot, and describing media honestly.
 *
 * Mirrors the order `apps/web` uses: the smallest variant that fills the slot, falling back to the poster for a
 * video. Renditions carry short-lived signed URLs, so these are only ever read from a fresh server render.
 */

interface HasRenditions {
  renditions?: readonly Partial<MediaRendition>[];
}

/** The first rendition present among `preferred`, in that order, with a usable URL. */
export function pickRendition(
  media: HasRenditions | null | undefined,
  preferred: readonly string[],
): { url: string; width?: number; height?: number } | null {
  const renditions = media?.renditions ?? [];
  for (const variant of preferred) {
    const found = renditions.find((rendition) => rendition.variant === variant && rendition.url);
    if (found?.url) {
      return { url: found.url, width: found.width, height: found.height };
    }
  }
  return null;
}

/** A thumbnail for a grid tile: THUMB, then SMALL, then a video's POSTER, then MEDIUM. */
export function thumbnailOf(media: HasRenditions | null | undefined) {
  return pickRendition(media, ['THUMB', 'SMALL', 'POSTER', 'MEDIUM']);
}

/** Bytes as a short human size, binary units, one decimal from MB up. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** What a media kind is called on screen. */
export function kindLabel(kind: string): string {
  switch (kind) {
    case 'IMAGE':
      return 'Image';
    case 'VIDEO':
      return 'Video';
    case 'GIF':
      return 'GIF';
    case 'AUDIO':
      return 'Voice note';
    case 'DOCUMENT':
      return 'Document';
    default:
      return kind;
  }
}

/** What a processing status is called on screen, and which pill it wears. */
export function statusOf(status: string): { label: string; pill: string } {
  switch (status) {
    case 'READY':
      return { label: 'Ready', pill: 'nx-pill-success' };
    case 'PENDING':
      return { label: 'Waiting for upload', pill: 'nx-pill-neutral' };
    case 'UPLOADED':
    case 'PROCESSING':
      return { label: 'Processing', pill: 'nx-pill-neutral' };
    case 'FAILED':
      return { label: 'Processing failed', pill: 'nx-pill-warning' };
    case 'REJECTED':
      return { label: 'Rejected', pill: 'nx-pill-warning' };
    default:
      return { label: status, pill: 'nx-pill-neutral' };
  }
}
