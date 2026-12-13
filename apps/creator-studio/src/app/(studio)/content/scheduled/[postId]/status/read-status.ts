import { api, ApiError } from '@/lib/api';
import { canonicalScheduledPostId } from '../../status-copy';

type ScheduleStatus = 'scheduled' | 'published' | 'unavailable' | 'unconfirmed';

/** Check one current owner view, without exposing body, identifiers or another viewer’s post. */
export async function readScheduledStatus(postId: string): Promise<ScheduleStatus> {
  const id = canonicalScheduledPostId(postId);
  if (!id) return 'unavailable';

  try {
    const post = await api<{
      id?: unknown;
      isOwn?: unknown;
      state?: unknown;
      scheduledFor?: unknown;
      archivedAt?: unknown;
      pendingApproval?: unknown;
    } | null>(`/api/v1/posts/${id}`, { method: 'GET', cache: 'no-store', expectedStatus: 200 });

    if (
      !post ||
      typeof post.id !== 'string' ||
      post.id.toLowerCase() !== id ||
      post.isOwn !== true
    ) {
      return 'unavailable';
    }

    if (
      post.state === 'SCHEDULED' &&
      (post.archivedAt === undefined || post.archivedAt === null) &&
      post.pendingApproval === false &&
      typeof post.scheduledFor === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(post.scheduledFor) &&
      Number.isFinite(Date.parse(post.scheduledFor))
    ) {
      return 'scheduled';
    }
    if (
      post.state === 'PUBLISHED' &&
      (post.archivedAt === undefined || post.archivedAt === null) &&
      post.pendingApproval === false &&
      (post.scheduledFor === undefined || post.scheduledFor === null)
    ) {
      return 'published';
    }
    return 'unconfirmed';
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      return 'unavailable';
    }
    return 'unconfirmed';
  }
}
