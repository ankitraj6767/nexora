import { isUuid } from '../content/post-receipt';
import type { UploadStatus } from '../library/upload-receipt';
export type ImageSlot = 'avatar' | 'cover';
export type ImageAsset = { assetId: string; status: UploadStatus };
export type ProfileImage = {
  userId: string;
  assetId: string | null;
  status: UploadStatus | null;
  kind?: string;
  url?: string;
};
const STATES = ['PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'];
export function validSlot(raw: unknown): raw is ImageSlot {
  return raw === 'avatar' || raw === 'cover';
}
export function imageAsset(raw: unknown, id: string): ImageAsset | null {
  if (!raw || typeof raw !== 'object' || !isUuid(id)) return null;
  const value = raw as Record<string, unknown>;
  return value.id === id &&
    value.kind === 'IMAGE' &&
    typeof value.status === 'string' &&
    STATES.includes(value.status)
    ? { assetId: id, status: value.status as UploadStatus }
    : null;
}
function safeRendition(raw: unknown, slot: ImageSlot): string | undefined {
  if (!Array.isArray(raw)) return undefined;
  for (const variant of slot === 'cover'
    ? ['LARGE', 'MEDIUM', 'SMALL', 'THUMB']
    : ['MEDIUM', 'SMALL', 'THUMB', 'LARGE']) {
    for (const item of raw as unknown[]) {
      if (!item || typeof item !== 'object') continue;
      const value = item as Record<string, unknown>;
      if (value.variant !== variant || typeof value.url !== 'string') continue;
      try {
        const url = new URL(value.url);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password)
          return value.url;
      } catch {
        /* malformed rendition */
      }
    }
  }
  return undefined;
}
export function ownProfileImage(raw: unknown, slot: ImageSlot): ProfileImage | null {
  if (!raw || typeof raw !== 'object' || !validSlot(slot)) return null;
  const value = raw as Record<string, unknown>;
  if (value.isSelf !== true || !isUuid(value.userId)) return null;
  const id = value[slot === 'avatar' ? 'avatarMediaId' : 'coverMediaId'];
  const media = value[slot];
  if (id == null)
    return media == null ? { userId: value.userId, assetId: null, status: null } : null;
  if (!isUuid(id)) return null;
  // A legacy processing or missing projection may be absent; do not claim READY from the ID alone.
  if (media == null) return { userId: value.userId, assetId: id, status: null };
  if (typeof media !== 'object') return null;
  const record = media as Record<string, unknown>;
  if (
    record.id !== id ||
    typeof record.kind !== 'string' ||
    typeof record.status !== 'string' ||
    !STATES.includes(record.status)
  )
    return null;
  const status = record.status as UploadStatus;
  const url = status === 'READY' ? safeRendition(record.renditions, slot) : undefined;
  return { userId: value.userId, assetId: id, status, kind: record.kind, ...(url ? { url } : {}) };
}
