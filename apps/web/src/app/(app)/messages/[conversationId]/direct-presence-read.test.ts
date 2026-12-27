import { afterEach, expect, it, vi } from 'vitest';
import {
  fetchDirectPresence,
  startDirectPresence,
  type PresenceRead,
} from './direct-presence-read';

const scope = {
  owner: '11111111-1111-4111-8111-111111111111',
  peerId: '22222222-2222-4222-8222-222222222222',
  conversationId: '33333333-3333-4333-8333-333333333333',
};
const positive = { kind: 'ready', signal: { online: true } } as const;
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  let retired = false;
  const read = vi.fn<(selected: typeof scope, signal: AbortSignal) => Promise<PresenceRead>>();
  const apply = vi.fn<(receipt: PresenceRead) => void>();
  return {
    doc,
    read,
    apply,
    hide: (hidden: boolean) => {
      doc.hidden = hidden;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    retire: () => {
      retired = true;
    },
    start: () => startDirectPresence({ scope, document: doc, read, apply, retired: () => retired }),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('one in-flight initial/current visible read, bounded refresh clears old status before uncertain response', async () => {
  const f = fixture(),
    pending = deferred<PresenceRead>();
  f.read.mockResolvedValueOnce(positive).mockReturnValueOnce(pending.promise);
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(f.apply.mock.calls.map((row) => row[0])).toEqual([{ kind: 'unavailable' }, positive]);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(f.read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.apply).toHaveBeenLastCalledWith({ kind: 'unavailable' });
  await vi.advanceTimersByTimeAsync(8000);
  expect(f.read.mock.calls[1]?.[1].aborted).toBe(true);
  pending.resolve(positive);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.apply).toHaveBeenLastCalledWith({ kind: 'unavailable' });
  stop();
});
it('hidden tab clears immediately, aborts late reply, no background polling; visible fresh read then cleanup', async () => {
  const f = fixture(),
    pending = deferred<PresenceRead>();
  f.read.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(positive);
  const stop = f.start();
  f.hide(true);
  expect(f.read.mock.calls[0]?.[1].aborted).toBe(true);
  pending.resolve(positive);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(f.apply).toHaveBeenLastCalledWith({ kind: 'unavailable' });
  expect(f.read).toHaveBeenCalledTimes(1);
  f.hide(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.apply).toHaveBeenLastCalledWith(positive);
  expect(f.read).toHaveBeenCalledTimes(2);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.read).toHaveBeenCalledTimes(2);
});
it('retired current owner discards late receipt and no further polling or visibility read', async () => {
  const f = fixture(),
    pending = deferred<PresenceRead>();
  f.read.mockReturnValueOnce(pending.promise);
  const stop = f.start();
  f.retire();
  pending.resolve(positive);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.apply).toHaveBeenLastCalledWith({ kind: 'unavailable' });
  f.hide(true);
  f.hide(false);
  expect(f.read).toHaveBeenCalledTimes(1);
  stop();
});
it('client exact no-store same-origin receipt; wrong owner or malformed response never display', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ scope, signal: { online: true } }))
    .mockResolvedValueOnce(
      Response.json({ scope: { ...scope, owner: scope.peerId }, signal: { online: true } }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  expect(await fetchDirectPresence(scope, controller.signal)).toEqual(positive);
  expect(fetch).toHaveBeenCalledWith(
    '/api/messages/presence?' + new URLSearchParams(scope).toString(),
    {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
    },
  );
  expect(await fetchDirectPresence(scope, controller.signal)).toEqual({ kind: 'unavailable' });
  expect(await fetchDirectPresence(scope, controller.signal)).toEqual({ kind: 'retired' });
});
