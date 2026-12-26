import {
  ANALYTICS_ENDPOINT,
  EVENT_BUCKET,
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
function anonymousId(scope: string | null): string {
  const local = storage('local');
  let id = local?.getItem(ANONYMOUS_ID_KEY) ?? null;
  const priorScope = local?.getItem(SIGNED_IN_MARK_KEY) ?? 'anonymous';
  if (!id || !/^an_[0-9a-f]{24}$/.test(id) || priorScope !== scope) {
    id = `an_${randomHex(12)}`;
    if (scope) local?.setItem(ANONYMOUS_ID_KEY, id);
  }
  if (scope && scope !== 'anonymous') local?.setItem(SIGNED_IN_MARK_KEY, scope);
  else if (scope === 'anonymous') local?.removeItem(SIGNED_IN_MARK_KEY);
  return id;
}

/**
 * The session: new after 30 minutes idle, or in a fresh tab (the browser's cold start). `sessionStorage` is
 * per-tab by definition, which is exactly that second rule.
 */
function sessionId(now: number, scope: string): string {
  const store = storage('session');
  try {
    const saved = JSON.parse(store?.getItem(SESSION_KEY) ?? 'null') as {
      id?: unknown;
      last?: unknown;
      scope?: unknown;
    } | null;
    if (
      saved?.scope === scope &&
      typeof saved.id === 'string' &&
      typeof saved.last === 'number' &&
      now - saved.last < SESSION_IDLE_MS
    ) {
      store?.setItem(SESSION_KEY, JSON.stringify({ id: saved.id, last: now, scope }));
      return saved.id;
    }
  } catch {
    // Unreadable: start a new session.
  }
  const id = uuidv7(now);
  store?.setItem(SESSION_KEY, JSON.stringify({ id, last: now, scope }));
  return id;
}

export interface QueueSettings {
  consent: ConsentState;
  minor: boolean;
  signedIn: boolean;
  /** Current nonsecret session-scope marker; null means do not collect. */
  scope: string | null;
  appVersion: string;
  locale: string;
}

export interface ForegroundReceipt {
  readonly scope: string;
  readonly id: string;
}

interface Pending {
  events: WireEvent[];
  attempt: number;
  scope: string;
  generation: number;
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
  private generation = 0;
  private disposed = false;
  private observedGpc = extras().globalPrivacyControl === true;
  private foreground: ForegroundReceipt | null = null;
  private readonly send: (body: string) => Promise<boolean>;

  constructor(settings: QueueSettings, send?: (body: string) => Promise<boolean>) {
    this.settings = settings;
    this.anonymous = anonymousId(settings.scope);
    this.send = send ?? postBatch;
  }

  /**
   * Applies a new consent reading. A refusal also empties what is queued: an event recorded under a grant that
   * has since been withdrawn must not leave the tab.
   */
  configure(settings: QueueSettings): void {
    if (this.disposed) return;
    const previous = this.settings;
    const ownerChanged =
      previous.scope !== settings.scope || previous.signedIn !== settings.signedIn;
    const gateChanged =
      ownerChanged || previous.consent !== settings.consent || previous.minor !== settings.minor;
    this.settings = settings;
    // A changed owner or policy invalidates even in-flight failures that have not yet returned.
    // Optional telemetry is deliberately dropped rather than reassigned or replayed under a new grant.
    if (gateChanged) this.retirePending();
    if (ownerChanged) this.anonymous = anonymousId(settings.scope);
    this.observeGpc();
  }

  private retirePending(): void {
    this.abandonForeground();
    this.generation++;
    this.queue = [];
    this.retry = [];
    this.clearTimer();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /** Observed GPC changes must retire R work (including old in-flight retries) and
   * the active foreground interval. Previously queued necessary events remain eligible
   * under the same owner and current consent, never a different scope. */
  private observeGpc(): boolean {
    const gpc = extras().globalPrivacyControl === true;
    if (gpc === this.observedGpc) return gpc;
    this.observedGpc = gpc;
    const necessary = (event: WireEvent) => EVENT_BUCKET[event.name] === 'N';
    const queue = this.queue.filter(necessary);
    const retry = this.retry
      .map((pending) => ({ ...pending, events: pending.events.filter(necessary) }))
      .filter((pending) => pending.events.length > 0);
    this.retirePending();
    if (!this.disposed) {
      this.queue = queue;
      this.retry = retry.map((pending) => ({ ...pending, generation: this.generation }));
      if (queue.length > 0)
        this.timer = setTimeout(() => void this.flush(), isMeteredConnection() ? 60_000 : 15_000);
      if (this.retry.length > 0)
        this.scheduleRetry(Math.min(...this.retry.map((pending) => pending.attempt)));
    }
    return gpc;
  }

  canCollect(name: AnalyticsEventName): boolean {
    const gpc = this.observeGpc();
    const { scope, signedIn, consent, minor } = this.settings;
    return (
      !this.disposed &&
      !!scope &&
      (signedIn ? scope !== 'anonymous' : scope === 'anonymous') &&
      mayCollect(name, !signedIn && consent === 'granted' ? 'unknown' : consent, {
        minor,
        globalPrivacyControl: gpc,
      })
    );
  }

  private eligible(pending: Pending): WireEvent[] {
    this.observeGpc();
    return pending.scope === this.settings.scope && pending.generation === this.generation
      ? pending.events.filter((event) => this.canCollect(event.name))
      : [];
  }

  track<N extends AnalyticsEventName>(
    name: N,
    properties: AnalyticsEventProperties[N],
    occurredAt: number = Date.now(),
  ): void {
    const scope = this.settings.scope;
    if (!scope || !this.canCollect(name)) return;
    const metered = isMeteredConnection();
    this.queue.push({
      eventId: uuidv7(occurredAt),
      name,
      schemaVersion: 1,
      occurredAt: new Date(occurredAt).toISOString(),
      anonymousId: this.anonymous,
      sessionId:
        this.foreground?.scope === scope ? this.foreground.id : sessionId(Date.now(), scope),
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

  /** An actual foreground interval has its own client-generated analytics session ID.
   * Starting a new interval never resurrects an ended receipt or touches auth session IDs. */
  foregroundGate(): string | null {
    return this.canCollect('session_ended') ? this.settings.scope + ':' + this.generation : null;
  }

  beginForeground(): ForegroundReceipt | null {
    const scope = this.settings.scope;
    if (!scope || !this.canCollect('session_started')) return null;
    if (this.foreground) return this.foreground;
    const id = uuidv7(Date.now());
    this.foreground = { scope, id };
    this.track('session_started', { screenCount: 1 });
    return this.foreground;
  }

  endForeground(receipt: ForegroundReceipt, durationMs: number, screenCount: number): void {
    if (receipt !== this.foreground) return;
    if (
      this.canCollect('session_ended') &&
      Number.isSafeInteger(durationMs) &&
      durationMs > 0 &&
      durationMs <= 12 * 60 * 60 * 1000 &&
      Number.isSafeInteger(screenCount) &&
      screenCount >= 1
    ) {
      this.track('session_ended', { durationMs, screenCount });
    }
    this.abandonForeground(receipt);
  }

  abandonForeground(receipt?: ForegroundReceipt): void {
    if (receipt && receipt !== this.foreground) return;
    if (!this.foreground) return;
    this.foreground = null;
    // Subsequent non-foreground events must never reuse an ended interval's ID.
    try {
      storage('session')?.removeItem(SESSION_KEY);
    } catch {
      /* Retirement never depends on storage access. */
    }
  }

  /** Sends everything queued now. Never throws; a failure schedules a retry. */
  async flush(): Promise<void> {
    this.observeGpc();
    this.clearTimer();
    const scope = this.settings.scope;
    if (this.queue.length === 0 || !scope || this.disposed) return;
    const batch = this.queue;
    const generation = this.generation;
    this.queue = [];
    for (const chunk of chunks(batch, scope)) {
      await this.deliver({ events: chunk, attempt: 0, scope, generation });
    }
  }

  /** Hand only current-scope eligible events to sendBeacon. No stale or withdrawn retries survive. */
  flushOnHide(): void {
    this.observeGpc();
    this.clearTimer();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const scope = this.settings.scope;
    if (!scope || this.disposed) {
      this.retirePending();
      return;
    }
    const all = [
      ...this.retry.flatMap((pending) => this.eligible(pending)),
      ...this.queue.filter((event) => this.canCollect(event.name)),
    ];
    this.queue = [];
    this.retry = [];
    for (const chunk of chunks(all, scope)) {
      const body = JSON.stringify({ scope, events: chunk });
      const beaconed =
        typeof navigator.sendBeacon === 'function' &&
        navigator.sendBeacon(ANALYTICS_ENDPOINT, new Blob([body], { type: 'application/json' }));
      if (!beaconed) void postBatch(body);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.retirePending();
  }

  /** Test seam: what is waiting to go. */
  depth(): number {
    return this.queue.length + this.retry.reduce((sum, pending) => sum + pending.events.length, 0);
  }

  private async deliver(pending: Pending): Promise<void> {
    const events = this.eligible(pending);
    if (events.length === 0) return;
    let ok = false;
    try {
      ok = await this.send(JSON.stringify({ scope: pending.scope, events }));
    } catch {
      /* A transport failure is eligible only under the same current scope and consent. */
    }
    if (ok || pending.attempt + 1 >= MAX_ATTEMPTS) return;
    const stillEligible = this.eligible({ ...pending, events });
    if (stillEligible.length === 0) return;
    this.retry.push({ ...pending, events: stillEligible, attempt: pending.attempt + 1 });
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
function chunks(events: WireEvent[], scope: string): WireEvent[][] {
  const out: WireEvent[][] = [];
  let current: WireEvent[] = [];
  const encoder = new TextEncoder();
  const overhead = encoder.encode(JSON.stringify({ scope, events: [] })).byteLength;
  let bytes = overhead;
  for (const event of events) {
    const size = encoder.encode(JSON.stringify(event)).byteLength + 1;
    if (overhead + size > MAX_BATCH_BYTES) continue;
    if (
      current.length > 0 &&
      (current.length >= MAX_BATCH_EVENTS || bytes + size > MAX_BATCH_BYTES)
    ) {
      out.push(current);
      current = [];
      bytes = overhead;
    }
    current.push(event);
    bytes += size;
  }
  if (current.length > 0) out.push(current);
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
      redirect: 'error',
    });
    // 429 and 5xx are transient; any other refusal is a client bug that retrying would only repeat.
    return !(response.status === 429 || response.status >= 500);
  } catch {
    return false;
  }
}
