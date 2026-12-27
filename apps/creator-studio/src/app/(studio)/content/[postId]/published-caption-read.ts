import { api } from '@/lib/api';
import { isUuid, ownAuthorId } from '../post-receipt';
import {
  editLimits,
  potentialPersonalCaption,
  publishedCaption,
  type EditLimits,
  type PublishedCaption,
} from './published-caption-receipt';

export const CAPTION_READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
async function actorAndLimits(): Promise<{ authorId: string; limits: EditLimits } | null> {
  const authorId = ownAuthorId(await api<unknown>('/api/v1/users/me', CAPTION_READ));
  if (!authorId) return null;
  const limits = editLimits(
    await api<unknown>('/api/v1/meta/config', { ...CAPTION_READ, anonymous: true }),
  );
  return limits ? { authorId, limits } : null;
}
export async function captionForPost(
  raw: unknown,
  postId: string,
): Promise<PublishedCaption | null> {
  if (!potentialPersonalCaption(raw) || !isUuid(postId)) return null;
  try {
    const ctx = await actorAndLimits();
    const result = ctx ? publishedCaption(raw, postId, ctx.authorId, ctx.limits) : null;
    return result?.editable ? result : null;
  } catch {
    return null;
  }
}
export async function currentCaption(
  postId: string,
): Promise<{ snapshot: PublishedCaption; limits: EditLimits } | null> {
  if (!isUuid(postId)) return null;
  const ctx = await actorAndLimits();
  if (!ctx) return null;
  const snapshot = publishedCaption(
    await api<unknown>('/api/v1/posts/' + encodeURIComponent(postId), CAPTION_READ),
    postId,
    ctx.authorId,
    ctx.limits,
  );
  return snapshot ? { snapshot, limits: ctx.limits } : null;
}
