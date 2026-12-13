import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { canonicalScheduledPostId } from './status-path';

type ScheduledStatus = 'scheduled' | 'published' | 'unavailable' | 'unconfirmed';

/** The ordinary GET allows public views. Here a separate, live signed-in owner check is mandatory. */
export async function readScheduledStatus(postId: unknown): Promise<ScheduledStatus> {
  const id = canonicalScheduledPostId(postId);
  if (!id) return 'unavailable';

  try {
    if ((await getViewer()).kind !== 'signed-in') return 'unavailable';

    const post = await api<{
      id?: unknown;
      isOwn?: unknown;
      state?: unknown;
      scheduledFor?: unknown;
      archivedAt?: unknown;
      pendingApproval?: unknown;
    } | null>(`/api/v1/posts/${id}`, {
      method: 'GET',
      expectedStatus: 200,
      cache: 'no-store',
      noRetry: true,
      rejectRedirect: true,
    });

    if (!post || canonicalScheduledPostId(post.id) !== id || post.isOwn !== true) {
      return 'unavailable';
    }
    if (
      (post.archivedAt !== undefined && post.archivedAt !== null) ||
      post.pendingApproval !== false
    ) {
      return 'unconfirmed';
    }

    if (
      post.state === 'SCHEDULED' &&
      typeof post.scheduledFor === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(post.scheduledFor) &&
      Number.isFinite(Date.parse(post.scheduledFor))
    ) {
      return 'scheduled';
    }
    if (
      post.state === 'PUBLISHED' &&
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
