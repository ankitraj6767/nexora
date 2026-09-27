import type { NextRequest } from 'next/server';
import { ACCESS_COOKIE } from '@/lib/session';
import { DEVICE_COOKIE, edgeHeadersFrom } from '@/lib/edge-core';

/**
 * `GET /api/realtime?c=<conversationId>,…` — the realtime gateway, relayed to the browser as server-sent events.
 *
 * <h2>Why a relay</h2>
 * The gateway authenticates with the bearer token, and this app keeps that token in an httpOnly cookie precisely so
 * no script can read it (adr/0012). So the browser never talks to the gateway: this handler reads the cookie on the
 * server, opens the socket, sends `AUTH`, subscribes to the caller's own `user:` channel and to the conversations it
 * asked for (the gateway checks membership), and forwards what arrives as `text/event-stream`. The token never
 * reaches the browser, and an `EventSource` sends the cookie with every reconnect.
 *
 * <h2>Lifetime</h2>
 * The gateway closes a socket within a minute of its access token expiring (`TOKEN_EXPIRED`, 4401). The stream ends
 * with it; the browser's `EventSource` reconnects on its own, the middleware refreshes the access cookie on that
 * request, and a new socket opens with the fresh token. A restart (1012) ends the stream the same way. The browser
 * is told `retry` so reconnects are spaced out rather than immediate.
 *
 * <h2>What is forwarded</h2>
 * `MSG`, `TYPING`, `RECEIPT` and `NOTIFICATION` data frames, each as an SSE event of that name whose data is
 * `{ch, d}`. Nothing the browser sends reaches the gateway — writes stay on the REST routes, which already carry
 * idempotency and rate limits — so this is strictly a read channel.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GATEWAY = process.env.NEXORA_REALTIME_URL ?? 'ws://localhost:8081/ws';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORWARDED = new Set(['MSG', 'TYPING', 'RECEIPT', 'NOTIFICATION']);
/** Well under the gateway's 45-second presence TTL, so an open tab keeps its owner online. */
const PING_MS = 25_000;
/** SSE comments keep proxies from closing an idle stream. */
const KEEPALIVE_MS = 15_000;
const MAX_CONVERSATIONS = 20;

/** The `sub` of the access token, unverified: it only chooses which `user:` channel to ask for, and the gateway
 * refuses any channel that is not the token's own. */
function subjectOf(token: string): string | null {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { sub?: string };
    return typeof payload.sub === 'string' && UUID.test(payload.sub) ? payload.sub : null;
  } catch {
    return null;
  }
}

export function GET(request: NextRequest): Response {
  const token = request.cookies.get(ACCESS_COOKIE)?.value;
  const userId = token ? subjectOf(token) : null;
  if (!token || !userId) {
    // 204 tells EventSource to stop reconnecting; there is nobody to relay for.
    return new Response(null, { status: 204 });
  }
  const conversations = (request.nextUrl.searchParams.get('c') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => UUID.test(id))
    .slice(0, MAX_CONVERSATIONS);
  const channels = [`user:${userId}`, ...conversations.map((id) => `conversation:${id}`)];

  // The edge headers let the gateway count this socket against the user's address rather than this server's —
  // otherwise every web user would share one per-address connection budget.
  const edge = edgeHeadersFrom(request.headers, request.cookies.get(DEVICE_COOKIE)?.value);

  const encoder = new TextEncoder();
  let socket: WebSocket | undefined;
  const timers: ReturnType<typeof setInterval>[] = [];

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (!closed) {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            closed = true;
          }
        }
      };
      const event = (name: string, data: unknown) =>
        write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      const finish = () => {
        if (closed) {
          return;
        }
        closed = true;
        timers.forEach(clearInterval);
        try {
          socket?.close(1000);
        } catch {
          // Already closing.
        }
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };

      // Reconnect after 3 s (plus the browser's own jitter), not instantly.
      write('retry: 3000\n\n');

      try {
        // `headers` is undici's extension to the WebSocket constructor (Node 22).
        socket = new WebSocket(GATEWAY, { headers: edge } as unknown as string[]);
      } catch {
        event('unavailable', {});
        finish();
        return;
      }

      socket.onopen = () => socket?.send(JSON.stringify({ t: 'AUTH', token }));
      socket.onmessage = (message) => {
        let frame: { t?: string; ch?: string; d?: unknown; code?: string };
        try {
          frame = JSON.parse(String(message.data)) as typeof frame;
        } catch {
          return;
        }
        if (frame.t === 'READY') {
          for (const ch of channels) {
            socket?.send(JSON.stringify({ t: 'SUB', ch }));
          }
          event('ready', { channels: conversations });
        } else if (frame.t === 'SUBBED') {
          event('subscribed', { ch: frame.ch });
        } else if (frame.t && FORWARDED.has(frame.t)) {
          event(frame.t, { ch: frame.ch, d: frame.d });
        } else if (frame.t === 'ERROR' && frame.code) {
          // Token expiry, a restart, a refused subscription: tell the page, then the close follows.
          event('gateway-error', { code: frame.code });
        }
      };
      socket.onerror = () => {
        event('unavailable', {});
        finish();
      };
      socket.onclose = () => finish();

      timers.push(
        setInterval(() => {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ t: 'PING' }));
          }
        }, PING_MS),
        setInterval(() => write(': keepalive\n\n'), KEEPALIVE_MS),
      );

      request.signal.addEventListener('abort', finish);
    },
    cancel() {
      timers.forEach(clearInterval);
      try {
        socket?.close(1000);
      } catch {
        // Already closing.
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      // Disables response buffering in nginx-style proxies, which would otherwise hold events back.
      'X-Accel-Buffering': 'no',
    },
  });
}
