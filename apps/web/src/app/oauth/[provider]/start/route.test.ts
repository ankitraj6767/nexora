import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  exchange: vi.fn<(path: string, options: unknown) => Promise<unknown>>(),
  cookies: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.exchange,
}));
import { GET } from './route';
import { ApiError } from '@/lib/api';
const origin = 'https://fixture.example.invalid';
const nonce = 'A'.repeat(43);
const jar = new Map<string, string>();
const set = vi.fn((name: string, value: string) => {
  jar.set(name, value);
});
const get = vi.fn((name: string) => {
  const value = jar.get(name);
  return value === undefined ? undefined : { value };
});
const fetchGuard = vi.fn(() => {
  throw new Error('Synthetic OAuth start must not use the network');
});
function start(provider = 'google', webOrigin = origin) {
  return GET(new NextRequest(new URL(`/oauth/${provider}/start`, webOrigin)), {
    params: Promise.resolve({ provider }),
  });
}
function receipt(provider: 'google' | 'apple', endpoint?: string, modify?: (url: URL) => void) {
  return (_path: string, options: unknown) => {
    const { body, onHeaders } = options as {
      body: { redirectUri: string; state: string; codeChallenge: string };
      onHeaders: (headers: Headers) => void;
    };
    onHeaders(new Headers({ 'content-type': 'application/json' }));
    const url = new URL(
      endpoint ??
        (provider === 'google'
          ? 'https://accounts.google.com/o/oauth2/v2/auth'
          : 'https://appleid.apple.com/auth/authorize'),
    );
    const values = {
      client_id: 'synthetic-client',
      redirect_uri: body.redirectUri,
      state: body.state,
      nonce,
      response_type: 'code',
      ...(provider === 'google'
        ? {
            scope: 'openid email profile',
            code_challenge: body.codeChallenge,
            code_challenge_method: 'S256',
            prompt: 'select_account',
          }
        : { scope: 'name email', response_mode: 'form_post' }),
    };
    Object.entries(values).forEach(([key, value]) => url.searchParams.set(key, value));
    modify?.(url);
    return Promise.resolve({
      authorizationUrl: url.toString(),
      nonce,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
  };
}
beforeEach(() => {
  vi.stubEnv('NEXORA_WEB_ORIGIN', origin);
  vi.stubGlobal('fetch', fetchGuard);
  jar.clear();
  get.mockClear();
  set.mockReset().mockImplementation((name, value) => {
    jar.set(name, value);
  });
  mocks.cookies.mockReset().mockResolvedValue({ get, set });
  mocks.exchange.mockReset().mockRejectedValue(new Error('Unexpected synthetic exchange'));
});
afterEach(() => {
  expect(fetchGuard).not.toHaveBeenCalled();
  fetchGuard.mockClear();
  vi.unstubAllEnvs();
});
it.each(['google', 'apple'] as const)(
  'redirects only after exact native 200 provider/nonce/state/redirect and attempt cookie readback (%s)',
  async (provider) => {
    mocks.exchange.mockImplementationOnce(receipt(provider));
    const result = await start(provider);
    const destination = new URL(result.headers.get('location') ?? '');
    const saved = JSON.parse(jar.get('nx_oauth') ?? '{}') as {
      provider?: string;
      intent?: string;
      state?: string;
      verifier?: string;
      nonce?: string;
    };
    expect(saved).toMatchObject({
      provider,
      intent: 'signin',
      nonce,
      state: destination.searchParams.get('state'),
    });
    expect(destination.searchParams.get('redirect_uri')).toBe(
      `${origin}/oauth/${provider}/callback`,
    );
    if (provider === 'google')
      expect(destination.searchParams.get('code_challenge')).toBe(
        createHash('sha256')
          .update(saved.verifier ?? '')
          .digest('base64url'),
      );
    expect(mocks.exchange).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/auth/oauth/${provider}/authorize`,
      expect.objectContaining({
        method: 'POST',
        anonymous: true,
        expectedStatus: 200,
        rejectRedirect: true,
        noRetry: true,
      }),
    );
    expect(set).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('nx_oauth');
  },
);
it.each([null, {}, { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth', nonce }])(
  'rejects incomplete native receipt without setting a pending attempt or provider redirect',
  async (raw) => {
    mocks.exchange.mockImplementationOnce((_path, options) => {
      (options as { onHeaders: (headers: Headers) => void }).onHeaders(
        new Headers({ 'content-type': 'application/json' }),
      );
      return Promise.resolve(raw);
    });
    const result = await start();
    expect(result.headers.get('location')).toBe(origin + '/login?oauth=OAUTH_FAILED');
    expect(set).not.toHaveBeenCalled();
  },
);
it('rejects exact mismatched state or untrusted provider destination, without saving attempt', async () => {
  mocks.exchange
    .mockImplementationOnce(
      receipt('google', undefined, (url) => url.searchParams.set('state', 'wrong')),
    )
    .mockImplementationOnce(receipt('google', 'https://fixture-untrusted.invalid/authorize'));
  expect((await start()).headers.get('location')).toBe(origin + '/login?oauth=OAUTH_FAILED');
  expect((await start()).headers.get('location')).toBe(origin + '/login?oauth=OAUTH_FAILED');
  expect(set).not.toHaveBeenCalled();
});
it('retains explicit isolated loopback provider mock but does not permit it on HTTPS app origin', async () => {
  const localOrigin = 'http://127.0.0.1:3100';
  const mock = 'http://127.0.0.1:18091/google/authorize';
  vi.stubEnv('NEXORA_WEB_ORIGIN', localOrigin);
  mocks.exchange.mockImplementationOnce(receipt('google', mock));
  expect((await start('google', localOrigin)).headers.get('location')).toMatch(
    /^http:\/\/127\.0\.0\.1:18091\/google\/authorize\?/,
  );
  jar.clear();
  set.mockClear();
  vi.stubEnv('NEXORA_WEB_ORIGIN', origin);
  mocks.exchange.mockImplementationOnce(receipt('google', mock));
  expect((await start()).headers.get('location')).toBe(origin + '/login?oauth=OAUTH_FAILED');
  expect(set).not.toHaveBeenCalled();
});
it('does not navigate to provider when local attempt cookie did not persist after exact receipt', async () => {
  set.mockImplementationOnce(() => undefined);
  mocks.exchange.mockImplementationOnce(receipt('google'));
  const result = await start();
  expect(result.headers.get('location')).toBe(origin + '/login?oauth=SESSION_NOT_PERSISTED');
  expect(jar.size).toBe(0);
  expect(mocks.exchange).toHaveBeenCalledTimes(1);
});
it('unknown provider is never exchanged', async () => {
  expect((await start('unknown')).headers.get('location')).toBe(origin + '/login');
  expect(mocks.exchange).not.toHaveBeenCalled();
});

it('unexpected native status, expired authorization and non-JSON all fail before a pending cookie is written', async () => {
  mocks.exchange
    .mockRejectedValueOnce(new ApiError(202, undefined, 'synthetic wrong status'))
    .mockImplementationOnce(async (path, options) => ({
      ...(await receipt('google')(path, options)),
      expiresAt: '2020-01-01T00:00:00Z',
    }))
    .mockImplementationOnce(async (path, options) => {
      const value = await receipt('google')(path, options);
      (options as { onHeaders: (headers: Headers) => void }).onHeaders(
        new Headers({ 'content-type': 'text/html' }),
      );
      return value;
    });
  expect((await start()).headers.get('location')).toBe(origin + '/login?oauth=UNKNOWN');
  expect((await start()).headers.get('location')).toBe(origin + '/login?oauth=OAUTH_FAILED');
  expect((await start()).headers.get('location')).toBe(origin + '/login?oauth=OAUTH_FAILED');
  expect(set).not.toHaveBeenCalled();
});
