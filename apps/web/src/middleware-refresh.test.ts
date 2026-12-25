import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { middleware } from './middleware';

function expiredRequest(access = true) {
  return new NextRequest('http://localhost:3100/feed', {
    headers: {
      cookie: [
        ...(access ? ['nx_at=expired-access'] : []),
        'nx_rt=old-refresh',
        'nx_did=web-synthetic-device',
      ].join('; '),
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

it.each([429, 503])('does not delete cookies after upstream refresh %i', async (status) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
  const request = expiredRequest();
  const result = await middleware(request);
  expect(result.cookies.get('nx_at')).toBeUndefined();
  expect(result.cookies.get('nx_rt')).toBeUndefined();
  expect(request.cookies.get('nx_at')?.value).toBe('expired-access');
  expect(request.cookies.get('nx_rt')?.value).toBe('old-refresh');
});

it('keeps cookies on a transport failure or unconfirmed credential pair', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('temporary network failure'))
    .mockResolvedValueOnce(Response.json({ accessToken: 'incomplete-pair' }));
  vi.stubGlobal('fetch', fetch);
  for (let i = 0; i < 2; i++) {
    const request = expiredRequest();
    const result = await middleware(request);
    expect(result.cookies.get('nx_at')).toBeUndefined();
    expect(result.cookies.get('nx_rt')).toBeUndefined();
    expect(request.cookies.get('nx_at')?.value).toBe('expired-access');
    expect(request.cookies.get('nx_rt')?.value).toBe('old-refresh');
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
});

it('clears both current and browser credentials only for native revocation', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(Response.json({ error: { code: 'SESSION_REVOKED' } }, { status: 401 })),
      ),
  );
  for (const request of [expiredRequest(), expiredRequest(false)]) {
    const result = await middleware(request);
    expect(result.cookies.get('nx_at')?.value).toBe('');
    expect(result.cookies.get('nx_rt')?.value).toBe('');
    expect(request.cookies.get('nx_at')).toBeUndefined();
    expect(request.cookies.get('nx_rt')).toBeUndefined();
  }
});

it('updates the request and browser with both confirmed replacement credentials', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' }));
  vi.stubGlobal('fetch', fetch);
  const request = expiredRequest();
  const result = await middleware(request);
  expect(request.cookies.get('nx_at')?.value).toBe('new-access');
  expect(request.cookies.get('nx_rt')?.value).toBe('new-refresh');
  expect(result.cookies.get('nx_at')).toMatchObject({ value: 'new-access', httpOnly: true });
  expect(result.cookies.get('nx_rt')).toMatchObject({ value: 'new-refresh', httpOnly: true });
  expect(fetch).toHaveBeenCalledTimes(1);
});
