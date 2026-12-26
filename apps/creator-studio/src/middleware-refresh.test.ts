import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from './middleware';
import { REFRESH_UNAVAILABLE_HEADER } from './lib/refresh-outcome';

const url = 'http://localhost:3200/synthetic';
const access = 'nxcr_at';
const refresh = 'nxcr_rt';
const marker = `x-middleware-request-${REFRESH_UNAVAILABLE_HEADER}`;

function request(path = url, cookie = `${access}=expired; ${refresh}=old-refresh`) {
  return new NextRequest(path, { headers: { cookie } });
}

describe('session refresh middleware', () => {
  it('keeps both cookies after an outage and marks the upstream attempt for this render', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('offline', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await middleware(request());

    expect(response.cookies.get(access)).toBeUndefined();
    expect(response.cookies.get(refresh)).toBeUndefined();
    expect(response.headers.get(marker)).toBe('1');
    expect(response.headers.get('x-middleware-request-cookie')).toContain('old-refresh');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not treat a generic 401 as authoritative revocation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(new Response('proxy refused', { status: 401 })),
    );
    const response = await middleware(request());
    expect(response.cookies.get(access)).toBeUndefined();
    expect(response.cookies.get(refresh)).toBeUndefined();
    expect(response.headers.get(marker)).toBe('1');
  });

  it('clears the current request and browser only after native SESSION_REVOKED', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ error: { code: 'SESSION_REVOKED' } }, { status: 401 }),
        ),
    );
    const response = await middleware(request());

    expect(response.cookies.get(access)?.value).toBe('');
    expect(response.cookies.get(refresh)?.value).toBe('');
    const current = response.headers.get('x-middleware-request-cookie') ?? '';
    expect(current).not.toContain('expired');
    expect(current).not.toContain('old-refresh');
    expect(response.headers.get(marker)).toBeNull();
  });

  it('persists both replacement credentials in the current request and response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const response = await middleware(request());

    expect(response.cookies.get(access)?.value).toBe('new-access');
    expect(response.cookies.get(refresh)?.value).toBe('new-refresh');
    const current = response.headers.get('x-middleware-request-cookie');
    expect(current).toContain(`${access}=new-access`);
    expect(current).toContain(`${refresh}=new-refresh`);
    expect(fetchMock.mock.calls[0]?.[1]).toHaveProperty('redirect', 'error');
  });

  it('strips a caller-supplied marker and never rotates on the cookie-clearing handler', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const response = await middleware(
      new NextRequest('http://localhost:3200/session/expired', {
        headers: {
          cookie: `${access}=expired; ${refresh}=old-refresh`,
          [REFRESH_UNAVAILABLE_HEADER]: '1',
        },
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.headers.get(marker)).toBeNull();
  });
});

describe('new browser device binding', () => {
  const login = 'http://localhost:3301/login';
  it('issues an opaque host-local HttpOnly Lax device id to both browser and same render', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const response = await middleware(request(login, ''));
    const device = response.cookies.get('nx_did');
    expect(device?.value).toMatch(/^studio-[0-9a-f-]{36}$/);
    expect(device?.httpOnly).toBe(true);
    expect(device?.sameSite).toBe('lax');
    expect(device?.path).toBe('/');
    expect(device?.maxAge).toBe(34560000);
    expect(device?.domain).toBeUndefined();
    expect(response.headers.get('x-middleware-request-cookie')).toContain(
      `nx_did=${device?.value ?? ''}`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    const second = await middleware(request(login, `nx_did=${device?.value ?? ''}`));
    expect(second.cookies.get('nx_did')).toBeUndefined();
    expect(second.headers.get('x-middleware-request-cookie')).toContain(
      `nx_did=${device?.value ?? ''}`,
    );
  });
  it('invalid device on new browser is replaced, and separate browsers receive different ids', async () => {
    const first = await middleware(request(login, 'nx_did=x'));
    const second = await middleware(request(login, ''));
    expect(first.cookies.get('nx_did')?.value).toMatch(/^studio-/);
    expect(first.cookies.get('nx_did')?.value).not.toBe(second.cookies.get('nx_did')?.value);
  });
  it('legacy access/refresh cookies are not retroactively assigned a new binding', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('offline', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await middleware(request());
    expect(response.cookies.get('nx_did')).toBeUndefined();
    expect(response.headers.get('x-middleware-request-cookie')).not.toContain('nx_did');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('existing valid binding is forwarded unchanged on refresh', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('offline', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await middleware(
      request(url, `${access}=expired; ${refresh}=old-refresh; nx_did=synthetic-device`),
    );
    expect(response.cookies.get('nx_did')).toBeUndefined();
    expect(fetchMock.mock.calls[0]?.[1]).toHaveProperty(
      'headers.X-Nexora-Device-Id',
      'synthetic-device',
    );
  });
});
