import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { ownAuthorId } from '../content/post-receipt';
import { instantKey } from '../content/scheduled/scheduled-receipt';
import { profileText, type ProfileText } from './profile-text-receipt';
import { ownProfileImage, type ImageSlot } from './profile-image-receipt';
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function optionalString(raw: unknown): raw is string | null | undefined {
  return raw == null || typeof raw === 'string';
}
interface Summary {
  displayName?: string;
  handle?: string;
  joinedAt?: string;
  verified: boolean;
  canSchedule: boolean | null;
}
interface InitialSlot {
  assetId: string | null;
  url?: string;
  processing: boolean;
  note?: string;
}
interface ProfileRead {
  ownerId: string;
  summary: Summary | null;
  text: ProfileText | null;
  avatar: InitialSlot | null;
  cover: InitialSlot | null;
}
function safePreview(raw: unknown, slot: ImageSlot, now: number): string | undefined {
  const media = object(raw);
  if (
    !media ||
    (media.kind !== 'IMAGE' && media.kind !== 'GIF') ||
    media.status !== 'READY' ||
    !Array.isArray(media.renditions)
  )
    return;
  const choices =
    slot === 'avatar'
      ? ['MEDIUM', 'SMALL', 'THUMB', 'LARGE']
      : ['LARGE', 'MEDIUM', 'SMALL', 'THUMB'];
  for (const variant of choices) {
    for (const rawRendition of media.renditions as unknown[]) {
      const r = object(rawRendition);
      if (
        r?.variant !== variant ||
        typeof r.url !== 'string' ||
        typeof r.expiresAt !== 'string' ||
        !instantKey(r.expiresAt) ||
        Date.parse(r.expiresAt) <= now ||
        /["'\\\s]/.test(r.url) ||
        Array.from(r.url).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
      )
        continue;
      try {
        const url = new URL(r.url);
        if (
          ['http:', 'https:'].includes(url.protocol) &&
          !url.username &&
          !url.password &&
          !url.hash
        )
          return r.url;
      } catch {
        /* Invalid or stale renditions do not become images. */
      }
    }
  }
}
function checkedSlot(
  raw: Record<string, unknown>,
  slot: ImageSlot,
  now: number,
): InitialSlot | null {
  const current = ownProfileImage(raw, slot);
  if (!current) return null;
  const url = current.status === 'READY' ? safePreview(raw[slot], slot, now) : undefined;
  const processing =
    current.status === 'PENDING' ||
    current.status === 'UPLOADED' ||
    current.status === 'PROCESSING';
  const note =
    current.assetId !== null && !processing && !url
      ? current.status === 'FAILED' || current.status === 'REJECTED'
        ? 'This image could not be processed.'
        : 'The current image preview is unavailable.'
      : undefined;
  return {
    assetId: current.assetId,
    processing,
    ...(url ? { url } : {}),
    ...(note ? { note } : {}),
  };
}
export function checkedProfile(raw: unknown, now = Date.now()): ProfileRead | null {
  const p = object(raw);
  const ownerId = ownAuthorId(p);
  if (!p || !ownerId) return null;
  const summary: Summary | null =
    optionalString(p.displayName) &&
    optionalString(p.handle) &&
    typeof p.verified === 'boolean' &&
    (p.joinedAt == null || (typeof p.joinedAt === 'string' && instantKey(p.joinedAt) !== null)) &&
    (p.canSchedulePosts == null || typeof p.canSchedulePosts === 'boolean')
      ? {
          verified: p.verified,
          canSchedule: typeof p.canSchedulePosts === 'boolean' ? p.canSchedulePosts : null,
          ...(typeof p.displayName === 'string' ? { displayName: p.displayName } : {}),
          ...(typeof p.handle === 'string' ? { handle: p.handle } : {}),
          ...(typeof p.joinedAt === 'string' ? { joinedAt: p.joinedAt } : {}),
        }
      : null;
  return {
    ownerId,
    summary,
    text: profileText(p),
    avatar: checkedSlot(p, 'avatar', now),
    cover: checkedSlot(p, 'cover', now),
  };
}
export type ProfileResult =
  | { status: 'ready'; profile: ProfileRead }
  | { status: 'denied' | 'unavailable' };
export async function readProfile(): Promise<ProfileResult> {
  try {
    const profile = checkedProfile(
      await api<unknown>('/api/v1/users/me', { expectedStatus: 200, cache: 'no-store' }),
    );
    return profile ? { status: 'ready', profile } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
