import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import { instantKey } from '../content/scheduled/scheduled-receipt';

type CaptionTrack = {
  language: string;
  label: string;
  available: boolean;
};
export type CaptionInventory =
  | { status: 'ready'; tracks: CaptionTrack[] }
  | { status: 'denied' }
  | { status: 'unavailable' };

const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
const unavailable: CaptionInventory = { status: 'unavailable' };
// CaptionProperties caps the configurable maximum at 100. Do not truncate an unverified list.
const MAX_TRACKS = 100;
// CaptionService canonicalises the primary language, optional script, region and variants.
const LANGUAGE =
  /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?(?:-(?:[0-9][A-Za-z0-9]{3}|[A-Za-z0-9]{5,8}))*$/;

function record(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

export function checkedCaptionTracks(raw: unknown, now = Date.now()): CaptionTrack[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_TRACKS) return null;
  const tracks: CaptionTrack[] = [];
  const languages = new Set<string>();
  const assets = new Set<string>();
  for (const entry of raw) {
    const row = record(entry);
    if (
      !row ||
      typeof row.language !== 'string' ||
      row.language.length > 35 ||
      !LANGUAGE.test(row.language) ||
      languages.has(row.language) ||
      !isUuid(row.captionAssetId) ||
      assets.has(row.captionAssetId.toLowerCase()) ||
      typeof row.label !== 'string' ||
      Array.from(row.label).length < 1 ||
      Array.from(row.label).length > 80 ||
      Array.from(row.label).some((char) => {
        const code = char.codePointAt(0) ?? -1;
        return (
          code < 32 ||
          code === 34 ||
          (code >= 127 && code <= 159) ||
          code === 0x2028 ||
          code === 0x2029
        );
      }) ||
      !instantKey(row.createdAt)
    )
      return null;
    let available = false;
    // Native null/omitted pairs mean the video or track is not ready. The signed URL is never
    // retained, returned, rendered or fetched; only its current receipt is summarized.
    if (row.url != null || row.expiresAt != null) {
      if (
        typeof row.url !== 'string' ||
        typeof row.expiresAt !== 'string' ||
        !instantKey(row.expiresAt)
      )
        return null;
      try {
        const url = new URL(row.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
          return null;
      } catch {
        return null;
      }
      available = Date.parse(row.expiresAt) > now;
    }
    languages.add(row.language);
    assets.add(row.captionAssetId.toLowerCase());
    tracks.push({ language: row.language, label: row.label, available });
  }
  return tracks;
}

/** Called only for the selected VIDEO on the current validated own-library page. */
export async function readVideoCaptions(
  ownerId: string,
  videoId: string,
): Promise<CaptionInventory> {
  if (!isUuid(ownerId) || !isUuid(videoId)) return unavailable;
  try {
    if (ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) !== ownerId) return unavailable;
    const raw = await api<unknown>(`/api/v1/media/${videoId}/captions`, READ);
    // Retire a response if the active account changed while the native list was in flight.
    if (ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) !== ownerId) return unavailable;
    const tracks = checkedCaptionTracks(raw);
    return tracks === null ? unavailable : { status: 'ready', tracks };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return unavailable;
  }
}
