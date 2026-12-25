import { isUuid } from './post-receipt';

export const MEDIA_PAGE_LIMIT = 48;
const KINDS = ['IMAGE', 'VIDEO', 'GIF'] as const;
const THUMBNAILS = ['THUMB', 'SMALL', 'POSTER', 'MEDIUM'] as const;

export interface OwnedMediaChoice {
  assetId: string;
  kind: (typeof KINDS)[number];
  /** Only the signed, viewer-bound library cursor from which this asset was selected. */
  sourceCursor: string | null;
  createdAt?: string;
  altText?: string;
  thumbnail?: string;
}

export interface OwnedMediaPage {
  choices: OwnedMediaChoice[];
  nextCursor: string | null;
}

function record(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

export function validLibraryCursor(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 4096);
}

function usableThumbnail(raw: unknown): string | undefined {
  if (!Array.isArray(raw)) return undefined;
  for (const variant of THUMBNAILS) {
    for (const rendition of raw) {
      const entry = record(rendition);
      if (entry?.variant !== variant || typeof entry.url !== 'string') continue;
      try {
        // Signed object-storage URLs are passed straight to the browser without credentials.
        const url = new URL(entry.url);
        if (url.protocol === 'https:' || url.protocol === 'http:') return entry.url;
      } catch {
        // A missing/expired/malformed preview does not authorize or invalidate the asset itself.
      }
    }
  }
  return undefined;
}

/** Only READY, supported and unattached assets from the authenticated owner's actual library page. */
export function parseOwnedMediaPage(
  raw: unknown,
  sourceCursor: string | null,
): OwnedMediaPage | null {
  const page = record(raw);
  if (!page || !Array.isArray(page.items) || page.items.length > MEDIA_PAGE_LIMIT) return null;
  const nextCursor = page.nextCursor ?? null;
  if (!validLibraryCursor(nextCursor) || (nextCursor === sourceCursor && nextCursor !== null))
    return null;

  const choices: OwnedMediaChoice[] = [];
  const seen = new Set<string>();
  for (const item of page.items) {
    const row = record(item);
    const media = record(row?.media);
    if (
      !row ||
      !media ||
      row.attachedToType != null ||
      row.attachedToId != null ||
      media.status !== 'READY' ||
      typeof media.kind !== 'string' ||
      !(KINDS as readonly string[]).includes(media.kind) ||
      !isUuid(media.id) ||
      seen.has(media.id)
    ) {
      continue;
    }
    seen.add(media.id);
    const createdAt =
      typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt))
        ? row.createdAt
        : undefined;
    const thumbnail = usableThumbnail(media.renditions);
    const altText =
      typeof media.altText === 'string' && media.altText.trim()
        ? media.altText.trim().slice(0, 1000)
        : undefined;
    choices.push({
      assetId: media.id,
      kind: media.kind as OwnedMediaChoice['kind'],
      sourceCursor,
      ...(createdAt ? { createdAt } : {}),
      ...(altText ? { altText } : {}),
      ...(thumbnail ? { thumbnail } : {}),
    });
  }
  return { choices, nextCursor };
}

export interface RequestedMedia {
  assetId: string;
  sourceCursor: string | null;
}

/** Exact, ordered UUIDs and the signed owner-library page from which each was picked. */
export function readRequestedMedia(form: FormData): RequestedMedia[] | null {
  const choices: RequestedMedia[] = [];
  const seen = new Set<string>();
  for (const assetId of form.getAll('mediaAssetIds')) {
    if (!isUuid(assetId) || seen.has(assetId)) return null;
    const values = form.getAll(`mediaCursor:${assetId}`);
    if (values.length !== 1 || typeof values[0] !== 'string') return null;
    const sourceCursor = values[0] || null;
    if (!validLibraryCursor(sourceCursor)) return null;
    seen.add(assetId);
    choices.push({ assetId, sourceCursor });
  }
  return choices;
}

export function mediaLimit(raw: unknown): number | null {
  const limit = record(raw)?.mediaPerPostMax;
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : null;
}
