import { api, ApiError } from '@/lib/api';
import {
  directPresenceScope,
  exactPresenceScope,
  nativePresenceSignal,
} from '@/lib/direct-presence';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;

export async function GET(request: Request): Promise<Response> {
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site')
    return new Response(null, { status: 403, headers });

  const params = new URL(request.url).searchParams;
  const owner = params.getAll('owner'),
    conversationId = params.getAll('conversationId'),
    peerId = params.getAll('peerId');
  const scope =
    owner.length === 1 &&
    conversationId.length === 1 &&
    peerId.length === 1 &&
    Array.from(params.keys()).length === 3
      ? exactPresenceScope({
          owner: owner[0],
          conversationId: conversationId[0],
          peerId: peerId[0],
        })
      : null;
  if (!scope) return new Response(null, { status: 400, headers });
  try {
    const viewer = await api<{ userId?: unknown }>('/api/v1/users/me', readScope);
    if (viewer?.userId !== scope.owner) return new Response(null, { status: 403, headers });
    const conversation = await api<unknown>(
      `/api/v1/conversations/${scope.conversationId}`,
      readScope,
    );
    const selected = directPresenceScope(conversation, scope.owner, scope.conversationId);
    if (selected?.peerId !== scope.peerId) return new Response(null, { status: 404, headers });
    const signal = nativePresenceSignal(
      await api<unknown>('/api/v1/presence/query', {
        ...readScope,
        method: 'POST',
        body: { userIds: [scope.peerId] },
      }),
      scope.peerId,
      Date.now(),
    );
    if (signal === undefined) return new Response(null, { status: 503, headers });
    return Response.json({ scope, signal }, { headers });
  } catch (error) {
    const status =
      error instanceof ApiError && [401, 403, 404].includes(error.status) ? error.status : 503;
    return new Response(null, { status, headers });
  }
}
