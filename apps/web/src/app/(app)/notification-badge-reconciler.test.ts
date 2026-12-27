import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchUnreadBadge, startUnreadReconciliation } from './notification-badge-reconciler';
import type { BadgeRead } from '@/lib/notification-unread';

const owner = '0191bedb-95c0-7000-8000-000000000001';
const other = '0191bedb-95c0-7000-8000-000000000002';
const known: BadgeRead = { kind: 'confirmed', owner, count: 0 };

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture(firstRead = false) {
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = new EventTarget();
  const read = vi.fn((_owner: string, _signal: AbortSignal) => Promise.resolve(known));
  const apply = vi.fn();
  let period: 30_000 | 60_000 = 30_000;
  let retired = false;
  let revision = 7;
  const stop = startUnreadReconciliation({
    owner,
    firstRead,
    period: () => period,
    // Real event targets provide add/remove; the fixture mutates visibility explicitly.
    document: document as Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>,
    window: window as Pick<Window, 'addEventListener' | 'removeEventListener'>,
    revision: () => revision,
    read,
    apply,
    retired: () => retired,
  });
  return {
    document,
    window,
    read,
    apply,
    stop,
    live: () => {
      period = 60_000;
    },
    revision: (v: number) => {
      revision = v;
    },
    retire: () => {
      retired = true;
    },
  };
}

it('runs one bounded visible scheduler, adjusts live cadence without recreating or duplicating it', async () => {
  const f = fixture();
  try {
    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.apply).toHaveBeenCalledWith(7, known);
    f.live();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.read).toHaveBeenCalledTimes(2);
    f.window.dispatchEvent(new Event('focus'));
    expect(f.read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    f.window.dispatchEvent(new Event('focus'));
    f.window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    expect(f.read).toHaveBeenCalledTimes(3);
  } finally {
    f.stop();
  }
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.read).toHaveBeenCalledTimes(3);
});

it('starts an unknown read once, aborts hidden in-flight scope and ignores obsolete response; resumes on visible', async () => {
  // Start the initial fetch pending and drive hiding before it settles.
  const f = fixture();
  let resolve: ((value: BadgeRead) => void) | undefined;
  f.read.mockImplementationOnce(
    () =>
      new Promise<BadgeRead>((done) => {
        resolve = done;
      }),
  );
  try {
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.read).toHaveBeenCalledOnce();
    const signal = f.read.mock.calls[0]?.[1];
    f.document.hidden = true;
    f.document.dispatchEvent(new Event('visibilitychange'));
    expect(signal?.aborted).toBe(true);
    resolve?.(known);
    await Promise.resolve();
    expect(f.apply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.read).toHaveBeenCalledOnce();
    f.revision(8);
    f.document.hidden = false;
    f.document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.apply).toHaveBeenCalledWith(8, known);
  } finally {
    f.stop();
  }
});

it('does not poll after owner scope retires', async () => {
  const f = fixture(true);
  await Promise.resolve();
  expect(f.read).toHaveBeenCalledOnce();
  f.retire();
  await vi.advanceTimersByTimeAsync(60_000);
  f.window.dispatchEvent(new Event('focus'));
  expect(f.read).toHaveBeenCalledOnce();
  f.stop();
});

it.each([
  [200, { viewerId: owner, unread: 0 }, known],
  [200, { viewerId: other, unread: 10 }, { kind: 'retired' }],
  [200, { viewerId: owner, unread: 1.5 }, { kind: 'unavailable' }],
  [401, null, { kind: 'retired' }],
  [403, null, { kind: 'retired' }],
  [503, null, { kind: 'unavailable' }],
] as const)(
  'fetches exact same-origin current count by harmless GET status %s',
  async (status, payload, expected) => {
    const mockFetch = vi.fn(() =>
      Promise.resolve(new Response(payload === null ? null : JSON.stringify(payload), { status })),
    );
    vi.stubGlobal('fetch', mockFetch);
    const signal = new AbortController().signal;
    expect(await fetchUnreadBadge(owner, signal)).toEqual(expected);
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith('/api/notifications/unread-count', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
    });
  },
);
