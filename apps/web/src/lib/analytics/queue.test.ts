import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_BATCH_BYTES, MAX_BATCH_EVENTS, type WireEvent } from './catalogue';
import { AnalyticsQueue, type QueueSettings } from './queue';

/**
 * Batching, gating and retry for the browser queue, with the transport injected.
 *
 * The queue is browser-only, so the few globals it reads (`window.screen`, the two storages and
 * `navigator`) are stubbed with the smallest shapes that satisfy it. Timers are faked: the flush interval
 * and the backoff are the behaviour under test, and waiting them out for real would make this suite slow
 * and flaky at once.
 */

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

function stubBrowser(connection?: { type?: string; saveData?: boolean }) {
  vi.stubGlobal('window', {
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    screen: { width: 390, height: 844 },
    devicePixelRatio: 3,
  });
  vi.stubGlobal('navigator', { connection, sendBeacon: vi.fn(() => true) });
}

const GRANTED: QueueSettings = {
  consent: 'granted',
  minor: false,
  signedIn: true,
  scope: 'fixture-scope-a',
  appVersion: '0.1.0',
  locale: 'en',
};

/** A transport that records every batch and answers with `result`. */
function recorder(result: boolean | (() => boolean) = true) {
  const batches: WireEvent[][] = [];
  const send = vi.fn((body: string) => {
    batches.push((JSON.parse(body) as { events: WireEvent[] }).events);
    return Promise.resolve(typeof result === 'function' ? result() : result);
  });
  return { batches, send };
}

function opened(queue: AnalyticsQueue, count: number) {
  for (let index = 0; index < count; index += 1) {
    queue.track('post_opened', { postId: `post-${index}`, source: 'feed' });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AnalyticsQueue batching', () => {
  it('holds events until the 15 s interval on an unmetered connection', async () => {
    const { batches, send } = recorder();
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 3);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(3);
    expect(queue.depth()).toBe(0);
    queue.dispose();
  });

  it('flushes as soon as 50 events are queued', async () => {
    const { batches, send } = recorder();
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 49);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).not.toHaveBeenCalled();
    opened(queue, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(batches.map((batch) => batch.length)).toEqual([50]);
    queue.dispose();
  });

  it('waits for 100 events or 60 s on a metered connection', async () => {
    stubBrowser({ type: 'cellular' });
    const { batches, send } = recorder();
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 60);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(batches.map((batch) => batch.length)).toEqual([60]);
    expect(batches[0]![0]!.context.isMetered).toBe(true);

    // The 100th event triggers the flush. At ~500 bytes an event, 100 of them exceed the 32 KiB cap, so the
    // flush goes out as more than one request — each within both caps.
    opened(queue, MAX_BATCH_EVENTS - 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    opened(queue, 1);
    await vi.advanceTimersByTimeAsync(0);
    const metered = batches.slice(1);
    expect(metered.reduce((sum, batch) => sum + batch.length, 0)).toBe(MAX_BATCH_EVENTS);
    for (const batch of metered) {
      expect(batch.length).toBeLessThanOrEqual(MAX_BATCH_EVENTS);
      expect(JSON.stringify({ events: batch }).length).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    }
    expect(queue.depth()).toBe(0);
    queue.dispose();
  });

  it('splits a flush under the 32 KiB payload cap', async () => {
    const { batches, send } = recorder();
    const queue = new AnalyticsQueue(GRANTED, send);
    // ~12 KiB each: three of them cannot share one batch.
    const postIds = Array.from(
      { length: 300 },
      (_, index) => `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`,
    );
    for (let index = 0; index < 3; index += 1) {
      queue.track('feed_impression', {
        feedKind: 'home',
        rankerVersion: 1,
        postIds,
        positions: [],
        dwellMs: [],
      });
    }
    await queue.flush();
    expect(batches.map((batch) => batch.length)).toEqual([2, 1]);
    for (const batch of batches) {
      expect(JSON.stringify({ events: batch }).length).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    }
    queue.dispose();
  });

  it('stamps every event with a unique v7 id and the documented context', async () => {
    const { batches, send } = recorder();
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 2);
    await queue.flush();
    const [first, second] = batches[0]!;
    expect(first!.eventId).not.toBe(second!.eventId);
    expect(first!.eventId[14]).toBe('7');
    expect(first!.anonymousId).toMatch(/^an_[0-9a-f]{24}$/);
    expect(first!.sessionId).toBe(second!.sessionId);
    expect(first!.context).toMatchObject({
      platform: 'web',
      appVersion: '0.1.0',
      locale: 'en',
      isMetered: false,
      screen: { width: 390, height: 844, density: 3 },
      consent: { analytics: true, version: 1 },
    });
    queue.dispose();
  });
});

describe('AnalyticsQueue consent', () => {
  it('drops a consent-gated event without a grant instead of buffering it', async () => {
    const { send } = recorder();
    const queue = new AnalyticsQueue(
      { ...GRANTED, consent: 'unknown', signedIn: false, scope: 'anonymous' },
      send,
    );
    opened(queue, 5);
    queue.track('app_opened', { coldStart: true });
    expect(queue.depth()).toBe(1);
    await queue.flush();
    expect(send).toHaveBeenCalledTimes(1);
    queue.dispose();
  });

  it('empties the queue when consent is withdrawn', () => {
    const { send } = recorder();
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 5);
    queue.track('app_opened', { coldStart: false });
    expect(queue.depth()).toBe(6);
    queue.configure({ ...GRANTED, consent: 'denied' });
    expect(queue.depth()).toBe(0);
    queue.dispose();
  });

  it('keeps nothing from a minor outside the eligible subset', () => {
    const { send } = recorder();
    const queue = new AnalyticsQueue({ ...GRANTED, minor: true }, send);
    opened(queue, 3);
    queue.track('onboarding_completed', {});
    expect(queue.depth()).toBe(1);
    queue.dispose();
  });
});

describe('AnalyticsQueue retry', () => {
  it('retries a failed batch with backoff and delivers it once the transport recovers', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // no jitter: exactly 2 s, 4 s, …
    let healthy = false;
    const { batches, send } = recorder(() => healthy);
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 2);
    await queue.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(queue.depth()).toBe(2);

    healthy = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(batches[1]).toEqual(batches[0]);
    expect(queue.depth()).toBe(0);
    queue.dispose();
  });

  it('discards a batch after five attempts', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { send } = recorder(false);
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 1);
    await queue.flush();
    await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000 + 16_000 + 60_000);
    expect(send).toHaveBeenCalledTimes(5);
    expect(queue.depth()).toBe(0);
    queue.dispose();
  });

  it('hands queued and retrying events to sendBeacon when the page hides', async () => {
    const { send } = recorder(false);
    const queue = new AnalyticsQueue(GRANTED, send);
    opened(queue, 1);
    await queue.flush();
    opened(queue, 2);
    queue.flushOnHide();
    // The stubbed navigator's sendBeacon is a bare vi.fn(); it never touches `this`.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const beacon = vi.mocked(navigator.sendBeacon);
    expect(beacon).toHaveBeenCalledTimes(1);
    const [url, blob] = beacon.mock.calls[0]!;
    expect(url).toBe('/api/analytics');
    const body = JSON.parse(await (blob as Blob).text()) as { events: WireEvent[] };
    expect(body.events).toHaveLength(3);
    expect(queue.depth()).toBe(0);
    queue.dispose();
  });
});

it('never resurrects the failed in-flight grant after withdrawal and a later regrant', async () => {
  const bodies: string[] = [];
  let finish!: (ok: boolean) => void;
  const send = vi.fn((body: string) => {
    bodies.push(body);
    return new Promise<boolean>((resolve) => {
      finish = resolve;
    });
  });
  const queue = new AnalyticsQueue(GRANTED, send);
  opened(queue, 1);
  const inFlight = queue.flush();
  expect(send).toHaveBeenCalledTimes(1);
  queue.configure({ ...GRANTED, consent: 'denied' });
  queue.configure(GRANTED);
  finish(false);
  await inFlight;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(bodies).toHaveLength(1);
  expect(queue.depth()).toBe(0);
  queue.dispose();
});

it('scope switch retires old queued/retrying events and rotates both pseudonymous IDs before new collection', async () => {
  const bodies: { scope: string; events: WireEvent[] }[] = [];
  const send = vi.fn((body: string) => {
    bodies.push(JSON.parse(body) as (typeof bodies)[number]);
    return Promise.resolve(bodies.length > 1);
  });
  const queue = new AnalyticsQueue(GRANTED, send);
  opened(queue, 1);
  await queue.flush();
  queue.track('app_opened', { coldStart: true });
  expect(queue.depth()).toBe(2);
  queue.configure({ ...GRANTED, scope: 'fixture-scope-b' });
  expect(queue.depth()).toBe(0);
  opened(queue, 1);
  await queue.flush();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(bodies).toHaveLength(2);
  expect(bodies.map((body) => body.scope)).toEqual(['fixture-scope-a', 'fixture-scope-b']);
  expect(bodies[1]?.events).toHaveLength(1);
  expect(bodies[1]?.events[0]?.anonymousId).not.toBe(bodies[0]?.events[0]?.anonymousId);
  expect(bodies[1]?.events[0]?.sessionId).not.toBe(bodies[0]?.events[0]?.sessionId);
  queue.dispose();
});

it('rechecks GPC on flush and beacon even without a new configure, and retains only eligible necessary events', async () => {
  const { send } = recorder(false);
  const queue = new AnalyticsQueue(GRANTED, send);
  opened(queue, 1);
  await queue.flush();
  opened(queue, 1);
  queue.track('app_opened', { coldStart: false });
  const beacon = vi.fn((_url: string, _blob: Blob) => true);
  vi.stubGlobal('navigator', { globalPrivacyControl: true, sendBeacon: beacon });
  queue.flushOnHide();
  expect(beacon).toHaveBeenCalledTimes(1);
  const blob = beacon.mock.calls[0]?.[1];
  expect(blob).toBeDefined();
  if (!blob) throw Error('Missing synthetic beacon');
  const body = JSON.parse(await blob.text()) as { scope: string; events: WireEvent[] };
  expect(body.scope).toBe(GRANTED.scope);
  expect(body.events.map((event) => event.name)).toEqual(['app_opened']);
  expect(queue.depth()).toBe(0);
  queue.dispose();
});

it('drops all events for an invalid session scope and refuses a signed-in marker in anonymous mode', async () => {
  const { send } = recorder();
  const queue = new AnalyticsQueue({ ...GRANTED, scope: null }, send);
  opened(queue, 1);
  queue.track('app_opened', { coldStart: true });
  queue.configure({ ...GRANTED, signedIn: false, scope: 'fixture-scope-a' });
  queue.track('app_opened', { coldStart: true });
  await queue.flush();
  expect(send).not.toHaveBeenCalled();
  expect(queue.depth()).toBe(0);
  queue.dispose();
});

it('retired queue cannot append retries after an in-flight delivery fails', async () => {
  let finish!: (ok: boolean) => void;
  const send = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const queue = new AnalyticsQueue(GRANTED, send);
  opened(queue, 1);
  const inFlight = queue.flush();
  queue.dispose();
  finish(false);
  await inFlight;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(queue.depth()).toBe(0);
});

it('foreground session receipt is one client ID, one positive end, and cannot replay or cross owner', async () => {
  const { batches, send } = recorder();
  const queue = new AnalyticsQueue(GRANTED, send);
  const receipt = queue.beginForeground();
  expect(receipt).not.toBeNull();
  if (!receipt) throw Error('Missing synthetic foreground receipt');
  expect(queue.beginForeground()).toBe(receipt);
  opened(queue, 1);
  queue.endForeground(receipt, 500, 2);
  queue.endForeground(receipt, 500, 2);
  await queue.flush();
  expect(batches.flat().map((event) => event.name)).toEqual([
    'session_started',
    'post_opened',
    'session_ended',
  ]);
  expect(batches.flat().every((event) => event.sessionId === receipt.id)).toBe(true);
  expect(batches.flat().at(-1)?.properties).toEqual({ durationMs: 500, screenCount: 2 });
  const next = queue.beginForeground();
  expect(next?.id).not.toBe(receipt.id);
  queue.configure({ ...GRANTED, scope: 'fixture-scope-b' });
  if (next) queue.endForeground(next, 1000, 1);
  await queue.flush();
  expect(send).toHaveBeenCalledTimes(1);
  queue.dispose();
});

it('observed GPC retires foreground ID and old R work even after GPC later returns false before a timer fires', async () => {
  const { batches, send } = recorder();
  const queue = new AnalyticsQueue(GRANTED, send);
  const old = queue.beginForeground();
  if (!old) throw Error('Missing old foreground fixture');
  opened(queue, 1);
  const gate = queue.foregroundGate();
  vi.stubGlobal('navigator', { globalPrivacyControl: true, sendBeacon: vi.fn(() => true) });
  queue.track('app_opened', { coldStart: false });
  expect(queue.foregroundGate()).toBeNull();
  vi.stubGlobal('navigator', { globalPrivacyControl: false, sendBeacon: vi.fn(() => true) });
  expect(queue.foregroundGate()).not.toBe(gate);
  queue.endForeground(old, 1000, 1);
  const current = queue.beginForeground();
  if (!current) throw Error('Missing current foreground fixture');
  expect(current.id).not.toBe(old.id);
  queue.endForeground(current, 100, 1);
  await queue.flush();
  expect(batches.flat().map((event) => event.name)).toEqual([
    'app_opened',
    'session_started',
    'session_ended',
  ]);
  expect(batches.flat().every((event) => event.sessionId !== old.id)).toBe(true);
  queue.dispose();
});

it('an in-flight R failure cannot resurrect after observed GPC and later regrant, even if storage retirement fails', async () => {
  let finish!: (ok: boolean) => void;
  const send = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const queue = new AnalyticsQueue(GRANTED, send);
  const receipt = queue.beginForeground();
  if (!receipt) throw Error('Missing synthetic foreground');
  opened(queue, 1);
  const delivery = queue.flush();
  vi.spyOn(window.sessionStorage, 'removeItem').mockImplementation(() => {
    throw Error('Storage refused');
  });
  vi.stubGlobal('navigator', { globalPrivacyControl: true, sendBeacon: vi.fn(() => true) });
  expect(queue.foregroundGate()).toBeNull();
  vi.stubGlobal('navigator', { globalPrivacyControl: false, sendBeacon: vi.fn(() => true) });
  expect(queue.foregroundGate()).not.toBeNull();
  finish(false);
  await delivery;
  queue.endForeground(receipt, 500, 1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(queue.depth()).toBe(0);
  queue.dispose();
});
