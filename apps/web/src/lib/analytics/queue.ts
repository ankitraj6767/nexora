import {
  ANALYTICS_ENDPOINT,
  CONSENT_NOTICE_VERSION,
  MAX_BATCH_BYTES,
  MAX_BATCH_EVENTS,
  mayCollect,
  uuidv7,
  type AnalyticsEventName,
  type AnalyticsEventProperties,
  type ConsentState,
  type WireContext,
  type WireEvent,
} from './catalogue';
import { connectionInfo, extras, isMeteredConnection } from '../network';

/**
 * The browser's analytics queue: batched, consent-gated, flushed through the same-origin route handler.
 *
 * Delivery follows `EVENT_SCHEMA.md` §5: up to 50 events or 15 seconds (100 and 60 seconds on a metered or
 * data-saving connection — telemetry does not get to spend somebody's data plan), exponential backoff for at most
 * five attempts, then discarded. On `pagehide` whatever is left goes by `navigator.sendBeacon`, which survives
 * the page being torn down where a `fetch` would be cancelled.
 *
 * There is no durable queue on the web: a tab that closes offline loses its last few events, which is the right
 * trade for telemetry (the mobile app, which is offline far more often, persists). Every event carries a
 * client-generated UUIDv7 so a retried batch cannot double-count.
 *
 * Browser only. Nothing here runs during server rendering; the provider creates the queue in an effect.
 */

/** `EVENT_SCHEMA.md` §1: low under 4 GiB, mid 4–6, high over 6. `deviceMemory` is Chromium-only and capped at 8. */
function deviceClass(): WireContext['deviceClass'] {
  const memory = extras().deviceMemory;
  if (typeof memory !== 'number') {
    return undefined;
  }
  return memory < 4 ? 'low' : memory <= 6 ? 'mid' : 'high';
}

const ANONYMOUS_ID_KEY = 'nx_aid';
const SIGNED_IN_MARK_KEY = 'nx_aid_signed_in';
const SESSION_KEY = 'nx_asid';
const SESSION_IDLE_MS = 30 * 60 * 1000;

function storage(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    // Storage is refused in some privacy modes. Ids then live only as long as the page.
    return null;
  }
}

function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  crypto.getRandomValues(values);
  return Array.from(values, (value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * The device-scoped anonymous id, rotated when somebody signs out (§1). The rotation is detected rather than
 * hooked: sign-out is a form post, so the next page load sees "was signed in, now is not" and mints a new id.
 */
function anonymousId(signedIn: boolean): string {
  const local = storage('local');
  let id = local?.getItem(ANONYMOUS_ID_KEY) ?? null;
  const wasSignedIn = local?.getItem(SIGNED_IN_MARK_KEY) === '1';
  if (!id || !/^an_[0-9a-f]{24}$/.test(id) || (wasSignedIn && !signedIn)) {
    id = `an_${randomHex(12)}`;
    local?.setItem(ANONYMOUS_ID_KEY, id);
  }
  if (signedIn) {
    local?.setItem(SIGNED_IN_MARK_KEY, '1');
  } else {
    local?.removeItem(SIGNED_IN_MARK_KEY);
  }
  return id;
}

/**
 * The session: new after 30 minutes idle, or in a fresh tab (the browser's cold start). `sessionStorage` is
 * per-tab by definition, which is exactly that second rule.
 */
function sessionId(now: number): string {
  const store = storage('session');
  try {
    const saved = JSON.parse(store?.getItem(SESSION_KEY) ?? 'null') as {
      id?: unknown;
      last?: unknown;
    } | null;
    if (
      saved &&
      typeof saved.id === 'string' &&
      typeof saved.last === 'number' &&
      now - saved.last < SESSION_IDLE_MS
    ) {
      store?.setItem(SESSION_KEY, JSON.stringify({ id: saved.id, last: now }));
      return saved.id;
    }
  } catch {
    // Unreadable: start a new session.
  }
  const id = uuidv7(now);
  store?.setItem(SESSION_KEY, JSON.stringify({ id, last: now }));
  return id;
}

export interface QueueSettings {
  consent: ConsentState;
  minor: boolean;
  signedIn: boolean;
  appVersion: string;
  locale: string;
}

interface Pending {
  events: WireEvent[];
  attempt: number;
}

const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 2_000;

export class AnalyticsQueue {
  private settings: QueueSettings;
  private queue: WireEvent[] = [];
  private retry: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private anonymous: string;
  private readonly send: (body: string) => Promise<boolean>;

  constructor(settings: QueueSettings, send?: (body: string) => Promise<boolean>) {
    this.settings = settings;
    this.anonymous = anonymousId(settings.signedIn);
    this.send = send ?? postBatch;
  }

  /**
   * Applies a new consent reading. A refusal also empties what is queued: an event recorded under a grant that
   * has since been withdrawn must not leave the tab.
   */
  configure(settings: QueueSettings): void {
    const previous = this.settings;
    if (
      previous.consent === settings.consent &&
      previous.minor === settings.minor &&
      previous.signedIn === settings.signedIn &&
      previous.appVersion === settings.appVersion &&
      previous.locale === settings.locale
    ) {
      return;
    }
    const signInChanged = settings.signedIn !== this.settings.signedIn;
    this.settings = settings;
    if (signInChanged) {
      this.anonymous = anonymousId(settings.signedIn);
    }
    const keep = (event: WireEvent) =>
      mayCollect(event.name, settings.consent, {
        minor: settings.minor,
        globalPrivacyControl: extras().globalPrivacyControl === true,
      });
    this.queue = this.queue.filter(keep);
    this.retry = this.retry
      .map((pending) => ({ ...pending, events: pending.events.filter(keep) }))
      .filter((pending) => pending.events.length > 0);
  }

  track<N extends AnalyticsEventName>(
    name: N,
    properties: AnalyticsEventProperties[N],
    occurredAt: number = Date.now(),
  ): void {
    const { consent, minor } = this.settings;
    if (
      !mayCollect(name, consent, {
        minor,
        globalPrivacyControl: extras().globalPrivacyControl === true,
      })
    ) {
      // Dropped, not buffered. See `mayCollect`.
      return;
    }
    const metered = isMeteredConnection();
    this.queue.push({
      eventId: uuidv7(occurredAt),
      name,
      schemaVersion: 1,
      occurredAt: new Date(occurredAt).toISOString(),
      anonymousId: this.anonymous,
      sessionId: sessionId(Date.now()),
      context: this.context(metered),
      properties: { ...properties },
    });
    const cap = metered ? MAX_BATCH_EVENTS : 50;
    if (this.queue.length >= cap) {
      void this.flush();
      return;
    }
    if (this.timer !== null) return;
    this.timer = setTimeout(() => void this.flush(), metered ? 60_000 : 15_000);
  }

  /** Sends everything queued now. Never throws; a failure schedules a retry. */
  async flush(): Promise<void> {
    this.clearTimer();
    if (this.queue.length === 0) {
      return;
    }
    const batch = this.queue;
    this.queue = [];
    for (const chunk of chunks(batch)) {
      await this.deliver({ events: chunk, attempt: 0 });
    }
  }

  /**
   * The page is going away: hand everything left to `sendBeacon`. Retries included — there will be no later.
   * Falls back to a `keepalive` fetch where the beacon is unavailable or refuses the payload.
   */
  flushOnHide(): void {
    this.clearTimer();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const all = [...this.retry.flatMap((pending) => pending.events), ...this.queue];
    this.queue = [];
    this.retry = [];
    for (const chunk of chunks(all)) {
      const body = JSON.stringify({ events: chunk });
      const beaconed =
        typeof navigator.sendBeacon === 'function' &&
        navigator.sendBeacon(ANALYTICS_ENDPOINT, new Blob([body], { type: 'application/json' }));
      if (!beaconed) {
        void postBatch(body);
      }
    }
  }

  dispose(): void {
    this.clearTimer();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
    }
  }

  /** Test seam: what is waiting to go. */
  depth(): number {
    return this.queue.length + this.retry.reduce((sum, pending) => sum + pending.events.length, 0);
  }

  private async deliver(pending: Pending): Promise<void> {
    const ok = await this.send(JSON.stringify({ events: pending.events }));
    if (ok) {
      return;
    }
    if (pending.attempt + 1 >= MAX_ATTEMPTS) {
      // Five attempts, then discarded (§5). Analytics is never worth an unbounded buffer.
      return;
    }
    this.retry.push({ events: pending.events, attempt: pending.attempt + 1 });
    this.scheduleRetry(pending.attempt + 1);
  }

  private scheduleRetry(attempt: number): void {
    if (this.retryTimer !== null) {
      return;
    }
    // 2 s, 4 s, 8 s, 16 s — with jitter, so every tab that lost the network together does not return together.
    const delay = BASE_BACKOFF_MS * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      const due = this.retry;
      this.retry = [];
      void (async () => {
        for (const pending of due) {
          await this.deliver(pending);
        }
      })();
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private context(metered: boolean): WireContext {
    const connection = connectionInfo();
    let timezone: string | undefined;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      timezone = undefined;
    }
    const kind = deviceClass();
    return {
      platform: 'web',
      appVersion: this.settings.appVersion,
      locale: this.settings.locale,
      ...(timezone ? { timezone } : {}),
      ...(kind ? { deviceClass: kind } : {}),
      ...(connection?.type ? { networkType: connection.type } : {}),
      isMetered: metered,
      screen: {
        width: Math.round(window.screen.width),
        height: Math.round(window.screen.height),
        density: Math.round((window.devicePixelRatio || 1) * 100) / 100,
      },
      consent: { analytics: this.settings.consent === 'granted', version: CONSENT_NOTICE_VERSION },
    };
  }
}

/** Splits a batch under both caps (§5): 100 events and 32 KiB. */
function chunks(events: WireEvent[]): WireEvent[][] {
  const out: WireEvent[][] = [];
  let current: WireEvent[] = [];
  let bytes = 16;
  for (const event of events) {
    const size = JSON.stringify(event).length + 1;
    if (
      current.length > 0 &&
      (current.length >= MAX_BATCH_EVENTS || bytes + size > MAX_BATCH_BYTES)
    ) {
      out.push(current);
      current = [];
      bytes = 16;
    }
    current.push(event);
    bytes += size;
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

/** True when the batch was delivered or refused for good; false when it is worth retrying. */
async function postBatch(body: string): Promise<boolean> {
  try {
    const response = await fetch(ANALYTICS_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'same-origin',
    });
    // 429 and 5xx are transient; any other refusal is a client bug that retrying would only repeat.
    return !(response.status === 429 || response.status >= 500);
  } catch {
    return false;
  }
}
