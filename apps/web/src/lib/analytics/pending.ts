import { cookies } from 'next/headers';
import { cookieSecure, getAccessToken } from '../session';
import { analyticsScope } from './scope';
import {
  PENDING_EVENTS_COOKIE,
  readScopedPendingEvents,
  type AnalyticsEventName,
  type AnalyticsEventProperties,
  type PendingEvent,
} from './catalogue';

/**
 * Hands an event that happened inside a Server Action (or the OAuth callback) to the browser queue.
 *
 * <h2>Why not send it from here</h2>
 * Sign-in and registration end in `redirect()`, and the consent that decides whether an event may go is the new
 * account's — which only the next render can read. So the action records the fact in a short-lived cookie and the
 * browser's analytics provider, mounted on the page the redirect lands on, sends it through the same consent gate
 * as everything else. Nothing is sent that the gate would refuse, and the sign-in path gains no extra request.
 *
 * The cookie holds a name and a few enumerated values — never an address, a handle or a number somebody typed —
 * and lives for five minutes. Readable by script by design: the provider deletes it once consumed.
 */
export async function queueAnalyticsEvent<N extends AnalyticsEventName>(
  name: N,
  properties: AnalyticsEventProperties[N] & Record<string, string | number | boolean>,
): Promise<void> {
  try {
    const scope = analyticsScope(await getAccessToken());
    if (!scope) return;
    const jar = await cookies();
    const now = Date.now();
    const existing = readScopedPendingEvents(
      jar.get(PENDING_EVENTS_COOKIE)?.value ?? '[]',
      scope,
      now,
    ).slice(-4);
    const next: PendingEvent[] = [...existing, { scope, name, properties, at: now }];
    jar.set(PENDING_EVENTS_COOKIE, JSON.stringify(next), {
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 300,
      secure: cookieSecure(),
    });
  } catch {
    // Not writable here (a render rather than an action). Telemetry is never worth failing sign-in over.
  }
}
