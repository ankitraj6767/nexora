import { afterEach, expect, it, vi } from 'vitest';
import { recoverOwnedInviteList } from './invite-readback';

const { currentAccess, cookieWrite } = vi.hoisted(() => ({
  currentAccess: { value: 'fake-owner-a' },
  cookieWrite: vi.fn(),
}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get(name: string) {
        if (name === 'nx_at') return { value: currentAccess.value };
        if (name === 'nx_rt') return { value: 'not-spent-by-this-action' };
        return undefined;
      },
      set: cookieWrite,
      delete: cookieWrite,
    }),
  headers: () => Promise.resolve(new Headers()),
}));

const owner = '11111111-1111-4111-8111-111111111111';
const invite = '22222222-2222-4222-8222-222222222222';
const changedOwner = '33333333-3333-4333-8333-333333333333';

function pathname(input: string | URL | Request): string {
  return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    .pathname;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cookieWrite.mockClear();
  currentAccess.value = 'fake-owner-a';
});

it('does not spend refresh state on the optional recovery read if the same request loses backend authorization', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ userId: owner }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  expect(await recoverOwnedInviteList(owner, invite)).toBeNull();
  expect(fetch.mock.calls.map(([url]) => pathname(url))).toEqual([
    '/api/v1/users/me',
    '/api/v1/invites',
  ]);
  expect(
    fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization')),
  ).toEqual(['Bearer fake-owner-a', 'Bearer fake-owner-a']);
  expect(cookieWrite).not.toHaveBeenCalled();
});

it('rechecks the original rendered owner and stops before the list on ordinary account switch', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ userId: changedOwner }));
  currentAccess.value = 'fake-owner-b';
  vi.stubGlobal('fetch', fetch);
  expect(await recoverOwnedInviteList(owner, invite)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0]!;
  expect(pathname(url)).toBe('/api/v1/users/me');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fake-owner-b');
  expect(cookieWrite).not.toHaveBeenCalled();
});

it('applies the single optional deadline across identity, successful headers and a stalled list body', async () => {
  const elapsed = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(elapsed.signal);
  let sendHeaders!: () => void;
  const headersDelivered = new Promise<void>((resolve) => {
    sendHeaders = resolve;
  });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ userId: owner }))
    .mockImplementationOnce((_input, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"items": [')); // headers + partial data only
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
          sendHeaders();
        },
      });
      return Promise.resolve(new Response(body));
    });
  vi.stubGlobal('fetch', fetch);

  const recovered = recoverOwnedInviteList(owner, invite);
  await headersDelivered;
  expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
  expect(fetch.mock.calls.map(([, init]) => init?.signal)).toEqual([
    elapsed.signal,
    elapsed.signal,
  ]);
  elapsed.abort(new DOMException('Controlled test deadline', 'TimeoutError'));
  expect(await recovered).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(cookieWrite).not.toHaveBeenCalled();
});
