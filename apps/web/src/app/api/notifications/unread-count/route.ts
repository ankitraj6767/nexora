import { api, ApiError } from '@/lib/api';
import { nativeUnreadCount, UNREAD_OWNER } from '@/lib/notification-unread';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;

/** Read-only same-origin relay. The browser never supplies an actor or sees the token. */
export async function GET(): Promise<Response> {
  try {
    const viewer = await api<{ userId?: unknown }>('/api/v1/users/me', scope);
    if (typeof viewer?.userId !== 'string' || !UNREAD_OWNER.test(viewer.userId)) {
      return new Response(null, { status: 503, headers });
    }
    const unread = nativeUnreadCount(
      await api<unknown>('/api/v1/notifications/unread-count', scope),
    );
    if (unread === null) return new Response(null, { status: 503, headers });
    return Response.json({ viewerId: viewer.userId, unread }, { headers });
  } catch (error) {
    const status =
      error instanceof ApiError && [401, 403].includes(error.status) ? error.status : 503;
    return new Response(null, { status, headers });
  }
}
