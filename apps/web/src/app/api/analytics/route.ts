import type { NextRequest } from 'next/server';
import { api, ApiError } from '@/lib/api';
import { ACCESS_COOKIE } from '@/lib/session';
import { analyticsScope } from '@/lib/analytics/scope';
import {
  EVENT_BUCKET,
  MAX_BATCH_BYTES,
  MAX_BATCH_EVENTS,
  isEventName,
  isUuid,
  type WireEvent,
} from '@/lib/analytics/catalogue';

/**
 * `POST /api/analytics` — the browser's analytics batches, forwarded to `POST /api/v1/analytics/events`.
 *
 * <h2>Why a relay</h2>
 * The session token lives in an httpOnly cookie that no script can read (adr/0012), and ingestion attributes
 * events by that session. So the queue posts here — by `fetch` normally, by `navigator.sendBeacon` on `pagehide`,
 * which cannot set headers but does send cookies — and this handler forwards with the caller's bearer token
 * through `api()`, exactly as a Server Action would. The middleware has already refreshed an expiring token.
 *
 * <h2>What it checks</h2>
 * Same-origin only (a cross-site page must not be able to write events into somebody's account), the §5 payload
 * caps, and the envelope shape. Names outside this app's catalogue are dropped. A consent-gated event from a
 * caller with no session is dropped here too: the server would refuse it (an anonymous caller has no recorded
 * consent), and not forwarding it is the stronger control. The server re-verifies everything else — consent,
 * the property deny-list, minor eligibility — because a browser's claims are only ever hints.
 *
 * <h2>Status codes</h2>
 * `204` for delivered and for refused-for-good alike, so the queue does not retry a batch the API will never
 * accept. `503` when the API was unreachable or rate-limited, which the queue backs off and retries.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Narrows one untrusted event to the wire shape, or `null` when it is malformed. */
function sanitise(value: unknown, signedIn: boolean): WireEvent | null {
  if (!isRecord(value)) {
    return null;
  }
  const { eventId, name, schemaVersion, occurredAt, anonymousId, sessionId, context, properties } =
    value;
  if (
    !isUuid(eventId) ||
    !isEventName(name) ||
    typeof schemaVersion !== 'number' ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 1 ||
    typeof occurredAt !== 'string' ||
    !ISO_INSTANT.test(occurredAt) ||
    typeof anonymousId !== 'string' ||
    anonymousId.length > 64 ||
    !isUuid(sessionId) ||
    !isRecord(context) ||
    context.platform !== 'web' ||
    !isRecord(properties)
  ) {
    return null;
  }
  if (!signedIn && EVENT_BUCKET[name] === 'R') {
    return null;
  }
  return {
    eventId,
    name,
    schemaVersion,
    occurredAt,
    anonymousId,
    sessionId,
    context: context as unknown as WireEvent['context'],
    properties,
  };
}

/** True when the request comes from this origin. `sendBeacon` and `fetch` both send `Origin` on a POST. */
function sameOrigin(request: NextRequest): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') {
    return false;
  }
  const origin = request.headers.get('origin');
  return origin === null ? site === 'same-origin' : origin === request.nextUrl.origin;
}

export async function POST(request: NextRequest): Promise<Response> {
  if (!sameOrigin(request)) {
    return new Response(null, { status: 403 });
  }
  const text = await request.text();
  if (text.length === 0 || new TextEncoder().encode(text).byteLength > MAX_BATCH_BYTES) {
    return new Response(null, { status: 413 });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.events)) {
    return new Response(null, { status: 400 });
  }
  const token = request.cookies.get(ACCESS_COOKIE)?.value;
  const scope = analyticsScope(token);
  // A batch is always bound to the document that collected it, including anonymous
  // strictly-necessary events. Old/unbound clients and a changed cookie retire it.
  if (!scope || parsed.scope !== scope) return new Response(null, { status: 204 });
  const signedIn = Boolean(token);
  const events = parsed.events
    .slice(0, MAX_BATCH_EVENTS)
    .map((event) => sanitise(event, signedIn))
    .filter((event): event is WireEvent => event !== null);
  if (events.length === 0) {
    return new Response(null, { status: 204 });
  }
  try {
    await api<unknown>('/api/v1/analytics/events', {
      method: 'POST',
      body: { events },
      expectedStatus: 202,
      noRetry: true,
      rejectRedirect: true,
      anonymous: !signedIn,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status !== 429 && error.status < 500) {
      // Refused for good (a malformed envelope). Retrying would repeat it.
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 204 });
}
