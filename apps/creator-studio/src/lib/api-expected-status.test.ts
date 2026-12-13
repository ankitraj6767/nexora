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

it('rejects other success statuses and redirects for an exact mutation receipt', async () => {
  const response = Response.json({ ignored: true }, { status: 200 });
  const consume = vi.spyOn(response, 'text');
  const onHeaders = vi.fn();
  const fetch = vi.fn().mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);

  await expect(
    api('/synthetic/schedule', { method: 'DELETE', expectedStatus: 204, onHeaders }),
  ).rejects.toMatchObject({ status: 200, message: 'Request outcome could not be confirmed' });
  expect(consume).not.toHaveBeenCalled();
  expect(onHeaders).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/\/synthetic\/schedule$/),
    expect.objectContaining({ method: 'DELETE', redirect: 'error' }),
  );
});

it('accepts the exact empty receipt and leaves default success behavior unchanged', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ retained: true }));
  vi.stubGlobal('fetch', fetch);

  await expect(
    api('/synthetic/schedule', { method: 'DELETE', expectedStatus: 204 }),
  ).resolves.toBeUndefined();
  await expect(api('/synthetic')).resolves.toEqual({ retained: true });
  expect(fetch.mock.calls[1]?.[1]).not.toHaveProperty('redirect');
});
