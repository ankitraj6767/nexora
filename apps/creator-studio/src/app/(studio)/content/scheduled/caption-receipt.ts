import { isUuid } from '../post-receipt';
import {
  currentOwnedSchedule,
  checkedScheduledMutation,
  type OwnedScheduledPost,
} from './scheduled-receipt';

export type CaptionSnapshot = OwnedScheduledPost & { body: string; mediaIds: string[] };
export function captionBody(body: unknown): string | null {
  if (typeof body !== 'string') return null;
  const value = body.trim().replace(/\n{3,}/g, '\n\n');
  return value.length > 0 && value.length <= 5000 ? value : null;
}
export function captionSnapshot(
  raw: unknown,
  postId: string,
  authorId: string,
): CaptionSnapshot | null {
  const basic = currentOwnedSchedule(raw, postId, authorId);
  if (!basic || !raw || typeof raw !== 'object') return null;
  const post = raw as Record<string, unknown>;
  if (post.body != null && typeof post.body !== 'string') return null;
  const media = post.media ?? [];
  if (!Array.isArray(media)) return null;
  const ids: string[] = [];
  for (const item of media as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const row = item as Record<string, unknown>;
    if (!isUuid(row.id)) return null;
    ids.push(row.id);
  }
  return { ...basic, body: typeof post.body === 'string' ? post.body : '', mediaIds: ids };
}
export function sameCaptionContext(a: CaptionSnapshot, b: CaptionSnapshot): boolean {
  return (
    a.postId === b.postId &&
    a.authorId === b.authorId &&
    a.audience === b.audience &&
    a.scheduledFor === b.scheduledFor &&
    a.mediaIds.length === b.mediaIds.length &&
    a.mediaIds.every((id, index) => id === b.mediaIds[index])
  );
}
export function exactCaptionReceipt(
  raw: unknown,
  original: CaptionSnapshot,
  body: string,
): CaptionSnapshot | null {
  // Compare full-precision schedule instants through the existing receipt checker.
  if (!checkedScheduledMutation(raw, original, original.scheduledFor)) return null;
  const next = captionSnapshot(raw, original.postId, original.authorId);
  return next?.body === body &&
    sameCaptionContext(original, { ...next, scheduledFor: original.scheduledFor })
    ? next
    : null;
}
