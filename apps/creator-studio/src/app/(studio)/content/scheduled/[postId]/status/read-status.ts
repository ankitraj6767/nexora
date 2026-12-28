import { api, ApiError } from '@/lib/api';
import { ownAuthorId } from '../../../post-receipt';
import { canonicalScheduledPostId } from '../../status-copy';
import { validScheduledInstant } from '../../scheduled-receipt';

type ScheduleStatus = 'scheduled' | 'published' | 'unavailable' | 'unconfirmed';
export type ScheduleStatusDetail =
  | { status: 'scheduled'; scheduledFor: string }
  | { status: Exclude<ScheduleStatus, 'scheduled'> };

/** Check one current owner view, without exposing body, identifiers or another viewer’s post. */
export async function readScheduledStatus(postId: string): Promise<ScheduleStatus> {
  return (await readScheduledStatusDetail(postId)).status;
}

/** Owner-only status plus an authoritative instant for a scheduled post, never a caption or identity. */
export async function readScheduledStatusDetail(postId: string): Promise<ScheduleStatusDetail> {
  const id = canonicalScheduledPostId(postId);
  if (!id) return { status: 'unavailable' };

  try {
    const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
    const owner = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!owner) return { status: 'unavailable' };
    const post = await api<{
      id?: unknown;
      isOwn?: unknown;
      authorId?: unknown;
      authorPage?: unknown;
      communityId?: unknown;
      eventId?: unknown;
      state?: unknown;
      scheduledFor?: unknown;
      archivedAt?: unknown;
      pendingApproval?: unknown;
    } | null>(`/api/v1/posts/${id}`, read);

    if (
      !post ||
      typeof post.id !== 'string' ||
      post.id.toLowerCase() !== id ||
      post.isOwn !== true ||
      post.authorId !== owner ||
      post.authorPage != null ||
      post.communityId != null ||
      post.eventId != null
    ) {
      return { status: 'unavailable' };
    }

    const scheduledFor = validScheduledInstant(post.scheduledFor);
    if (
      post.state === 'SCHEDULED' &&
      (post.archivedAt === undefined || post.archivedAt === null) &&
      post.pendingApproval === false &&
      scheduledFor
    ) {
      return { status: 'scheduled', scheduledFor };
    }
    if (
      post.state === 'PUBLISHED' &&
      (post.archivedAt === undefined || post.archivedAt === null) &&
      post.pendingApproval === false &&
      (post.scheduledFor === undefined || post.scheduledFor === null)
    ) {
      return { status: 'published' };
    }
    return { status: 'unconfirmed' };
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      return { status: 'unavailable' };
    }
    return { status: 'unconfirmed' };
  }
}
