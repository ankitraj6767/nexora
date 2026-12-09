import { afterEach, expect, it, vi } from 'vitest';
import { api } from './api';

vi.mock('./session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(),
  setSession: vi.fn(),
  clearSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it('rejects an unexpected 2xx without waiting for response disposal or parsing the body', async () => {
  let finishCancel: () => void = () => {};
  const disposal = new Promise<void>((resolve) => {
    finishCancel = resolve;
  });
  const cancel = vi.fn(() => disposal);
  const response = Response.json({ fake: 'not a confirmation' }, { status: 202 });
  Object.defineProperty(response, 'body', { value: { cancel } });
  const consume = vi.spyOn(response, 'text');
  const observe = vi.fn();
  const fetch = vi.fn().mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  const pending = api('/synthetic', {
    expectedStatus: 200,
    onHeaders: observe,
  }).catch((error: unknown) => error);
  const stalled = Symbol('response stalled');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      pending,
      new Promise<typeof stalled>((resolve) => {
        timer = setTimeout(() => resolve(stalled), 125);
      }),
    ]);
    expect(outcome).not.toBe(stalled);
    expect(outcome).toMatchObject({
      status: 202,
      message: 'Request outcome could not be confirmed',
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(consume).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    clearTimeout(timer);
    finishCancel();
    await pending;
  }
});

it('still returns the complete expected response normally', async () => {
  const response = Response.json({ saved: true });
  const observe = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response));
  await expect(api('/synthetic', { expectedStatus: 200, onHeaders: observe })).resolves.toEqual({
    saved: true,
  });
  expect(observe).toHaveBeenCalledExactlyOnceWith(response.headers);
});
