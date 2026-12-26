import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OAuthAttempt } from '@/lib/oauth';
import { GET } from './route';
import { passkeyBinding } from '@/app/(app)/settings/security/passkey-session';

const doubles = vi.hoisted(() => ({
  exchange: vi.fn<(path: string, options: unknown) => Promise<unknown>>(),
  analytics: vi.fn<(event: string, details: unknown) => Promise<void>>(),
  cookies: vi.fn(),
}));

// Keep the actual route, attempt decoding/consumption and login/session logic. Only replace the
// request-scoped cookie storage and the exchange/analytics I/O boundaries.
vi.mock('next/headers', () => ({ cookies: doubles.cookies }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: doubles.exchange,
}));
vi.mock('@/lib/analytics/pending', () => ({ queueAnalyticsEvent: doubles.analytics }));

const origin = 'https://nexora.example';
const attempt = {
  provider: 'google',
  intent: 'signin',
  state: 'synthetic-state',
  verifier: 'synthetic-verifier',
  nonce: 'synthetic-nonce',
} satisfies OAuthAttempt;
const jar = new Map<string, string>();
const events: string[] = [];
const get = vi.fn((name: string) => {
  const value = jar.get(name);
  return value === undefined ? undefined : { value };
});
const remove = vi.fn(({ name }: { name: string; path: string }) => {
  events.push('clear attempt');
  jar.delete(name);
});
const set = vi.fn((name: string, value: string) => {
  events.push(name);
  jar.set(name, value);
});
const fetchGuard = vi.fn(() => {
  throw new Error('Unit test must not use the network');
});

function callback(fields: Record<string, string>) {
  const url = new URL('/oauth/google/callback', origin);
  url.search = new URLSearchParams(fields).toString();
  return GET(new NextRequest(url), { params: Promise.resolve({ provider: 'google' }) });
}

function expectAttemptCleared() {
  expect(remove).toHaveBeenCalledExactlyOnceWith({ name: 'nx_oauth', path: '/oauth' });
  expect(jar.has('nx_oauth')).toBe(false);
}

beforeEach(() => {
  vi.stubEnv('NEXORA_WEB_ORIGIN', origin);
  vi.stubGlobal('fetch', fetchGuard);
  jar.clear();
  events.length = 0;
  get.mockClear();
  remove.mockClear();
  set.mockReset().mockImplementation((name, value) => {
    events.push(name);
    jar.set(name, value);
  });
  doubles.cookies.mockReset().mockResolvedValue({ get, delete: remove, set });
  doubles.exchange.mockReset().mockRejectedValue(new Error('Unexpected OAuth exchange'));
  doubles.analytics.mockReset().mockImplementation(() => {
    events.push('analytics');
    return Promise.resolve();
  });
});

afterEach(() => {
  expect(fetchGuard).not.toHaveBeenCalled();
  fetchGuard.mockClear();
  vi.unstubAllEnvs();
});

describe('OAuth callback completion', () => {
  it.each<{ name: string; saved: OAuthAttempt | undefined; fields: Record<string, string> }>([
    {
      name: 'attempt is missing',
      saved: undefined,
      fields: { code: 'synthetic-code', state: attempt.state },
    },
    { name: 'state is missing', saved: attempt, fields: { code: 'synthetic-code' } },
    { name: 'state is empty', saved: attempt, fields: { code: 'synthetic-code', state: '' } },
    {
      name: 'state is stale',
      saved: attempt,
      fields: { code: 'synthetic-code', state: 'older-state' },
    },
    {
      name: 'the attempt is for a different provider',
      saved: { ...attempt, provider: 'apple' },
      fields: { code: 'synthetic-code', state: attempt.state },
    },
    {
      name: 'cancellation lacks a matching state',
      saved: { ...attempt, intent: 'link' },
      fields: { error: 'access_denied' },
    },
  ])('does not exchange when $name', async ({ saved, fields }) => {
    if (saved) jar.set('nx_oauth', JSON.stringify(saved));
    const result = await callback(fields);
    expect(result.status).toBe(303);
    const returnPath = saved?.intent === 'link' ? '/settings/security' : '/login';
    expect(result.headers.get('location')).toBe(origin + returnPath + '?oauth=OAUTH_FAILED');
    expectAttemptCleared();
    expect(doubles.exchange).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(doubles.analytics).not.toHaveBeenCalled();
  });

  it('consumes a cancelled link attempt without exchanging and retains the link-specific return path', async () => {
    jar.set('nx_oauth', JSON.stringify({ ...attempt, intent: 'link' }));
    const result = await callback({ state: attempt.state, error: 'access_denied' });
    expect(result.status).toBe(303);
    expect(result.headers.get('location')).toBe(origin + '/settings/security?oauth=CANCELLED');
    expectAttemptCleared();
    expect(doubles.exchange).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(doubles.analytics).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'consumes the attempt before exchange and only reports a saved session (write fails: %s)',
    async (writeFails) => {
      jar.set('nx_oauth', JSON.stringify(attempt));
      if (writeFails) {
        set.mockImplementationOnce(() => {
          events.push('session unavailable');
          throw new Error('Synthetic cookie store is not writable');
        });
      }
      doubles.exchange.mockImplementationOnce((_path, options) => {
        events.push('exchange');
        (options as { onHeaders: (headers: Headers) => void }).onHeaders(
          new Headers({ 'content-type': 'application/json' }),
        );
        return Promise.resolve({
          status: 'AUTHENTICATED',
          newDevice: true,
          reactivated: false,
          tokens: {
            tokenType: 'Bearer',
            accessToken: 'fake-access',
            refreshToken: 'fake-refresh',
            expiresIn: 900,
            accessTokenExpiresAt: '2027-01-01T00:15:00Z',
            refreshTokenExpiresAt: '2027-01-02T00:00:00Z',
            sessionId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210',
          },
        });
      });

      if (!writeFails)
        doubles.exchange.mockImplementationOnce(() => {
          events.push('read own onboarding');
          expect(jar.get('nx_at')).toBe('fake-access');
          expect(jar.get('nx_rt')).toBe('fake-refresh');
          return Promise.resolve({
            state: 'NOT_STARTED',
            currentStep: 1,
            completedSteps: [],
            skippedSteps: [],
            newlyCompleted: false,
          });
        });
      const result = await callback({ code: 'synthetic-code', state: attempt.state });
      expect(result.status).toBe(303);
      expect(result.headers.get('location')).toBe(
        origin + (writeFails ? '/login?oauth=SESSION_NOT_PERSISTED' : '/feed'),
      );
      expectAttemptCleared();
      expect(doubles.exchange).toHaveBeenNthCalledWith(1, '/api/v1/auth/oauth/google/code', {
        method: 'POST',
        anonymous: true,
        expectedStatus: 200,
        rejectRedirect: true,
        noRetry: true,
        onHeaders:
          doubles.exchange.mock.calls[0]?.[1] &&
          (doubles.exchange.mock.calls[0][1] as { onHeaders: (headers: Headers) => void })
            .onHeaders,
        body: {
          code: 'synthetic-code',
          codeVerifier: attempt.verifier,
          redirectUri: origin + '/oauth/google/callback',
          nonce: attempt.nonce,
        },
      });
      if (writeFails) {
        expect(doubles.exchange).toHaveBeenCalledTimes(1);
        expect(events).toEqual(['clear attempt', 'exchange', 'session unavailable']);
        expect(jar.size).toBe(0);
        expect(doubles.analytics).not.toHaveBeenCalled();
      } else {
        expect(doubles.exchange).toHaveBeenCalledTimes(2);
        expect(doubles.exchange).toHaveBeenNthCalledWith(2, '/api/v1/users/me/onboarding');
        expect(events).toEqual([
          'clear attempt',
          'exchange',
          'nx_at',
          'nx_rt',
          'read own onboarding',
          'analytics',
        ]);
        expect(jar.size).toBe(2);
        expect(doubles.analytics).toHaveBeenCalledExactlyOnceWith('login_completed', {
          method: 'google',
          mfaUsed: false,
        });
      }
    },
  );
});

const linkUser = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const linkSid = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const access = (sid = linkSid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: linkUser, sid })).toString('base64url') +
  '.fixture';
const linkAttempt = {
  ...attempt,
  intent: 'link',
  linkOwner: { userId: linkUser, binding: passkeyBinding(access(), linkUser)! },
} satisfies OAuthAttempt;

it('does not exchange link callback after a replacement session', async () => {
  jar.set('nx_oauth', JSON.stringify(linkAttempt));
  jar.set('nx_at', access(other));
  const result = await callback({ state: attempt.state, code: 'fixture-code' });
  expect(result.headers.get('location')).toBe(origin + '/settings/security?oauth=OAUTH_FAILED');
  expectAttemptCleared();
  expect(doubles.exchange).not.toHaveBeenCalled();
});
it.each([true, false])(
  'requires the exact own linked provider receipt (valid %s)',
  async (valid) => {
    jar.set('nx_oauth', JSON.stringify(linkAttempt));
    jar.set('nx_at', access());
    doubles.exchange
      .mockResolvedValueOnce({ isSelf: true, userId: linkUser })
      .mockImplementationOnce((_path, options) => {
        const expected = options as { onHeaders: (headers: Headers) => void };
        expected.onHeaders(new Headers({ 'content-type': 'application/json' }));
        return Promise.resolve({
          provider: valid ? 'GOOGLE' : 'APPLE',
          linkedAt: '2026-12-26T00:00:00Z',
          email: null,
        });
      });
    const result = await callback({ state: attempt.state, code: 'fixture-code' });
    expect(result.headers.get('location')).toBe(
      origin +
        (valid ? '/settings/security?connected=google' : '/settings/security?oauth=OAUTH_FAILED'),
    );
    expectAttemptCleared();
    expect(doubles.exchange).toHaveBeenNthCalledWith(
      2,
      '/api/v1/auth/oauth/google/link',
      expect.objectContaining({
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      }),
    );
    expect(doubles.exchange).toHaveBeenCalledTimes(2);
  },
);

it('persists a complete native OAuth pending signup only after exact exchange with no session or provider replay', async () => {
  jar.set('nx_oauth', JSON.stringify(attempt));
  const signup = {
    ticket: 'synthetic-ticket',
    email: 'fixture@example.invalid',
    suggestedName: 'Fixture',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  };
  doubles.exchange.mockImplementationOnce((_path, options) => {
    (options as { onHeaders: (headers: Headers) => void }).onHeaders(
      new Headers({ 'content-type': 'application/json' }),
    );
    return Promise.resolve({
      status: 'SIGNUP_REQUIRED',
      newDevice: false,
      reactivated: false,
      signup,
    });
  });
  const result = await callback({ code: 'synthetic-code', state: attempt.state });
  expect(result.headers.get('location')).toBe(origin + '/register/oauth');
  expectAttemptCleared();
  expect(jar.has('nx_at')).toBe(false);
  expect(jar.has('nx_rt')).toBe(false);
  expect(JSON.parse(jar.get('nx_oauth_signup') ?? '{}')).toEqual({
    ticket: signup.ticket,
    email: signup.email,
    provider: 'google',
    suggestedName: signup.suggestedName,
  });
  expect(doubles.analytics).toHaveBeenCalledExactlyOnceWith('registration_started', {
    method: 'google',
  });
  expect(doubles.exchange).toHaveBeenCalledTimes(1);
});
it.each([
  null,
  {},
  {
    status: 'SIGNUP_REQUIRED',
    newDevice: false,
    reactivated: false,
    signup: { ticket: 'synthetic-ticket' },
  },
  {
    status: 'AUTHENTICATED',
    newDevice: true,
    reactivated: false,
    tokens: { accessToken: 'fake-access', refreshToken: 'fake-refresh' },
  },
])('rejects malformed exchange without signup/session/event or repeat', async (body) => {
  jar.set('nx_oauth', JSON.stringify(attempt));
  doubles.exchange.mockImplementationOnce((_path, options) => {
    (options as { onHeaders: (headers: Headers) => void }).onHeaders(
      new Headers({ 'content-type': 'application/json' }),
    );
    return Promise.resolve(body);
  });
  const result = await callback({ code: 'synthetic-code', state: attempt.state });
  expect(result.headers.get('location')).toBe(origin + '/login?oauth=OAUTH_FAILED');
  expectAttemptCleared();
  expect(jar.size).toBe(0);
  expect(set).not.toHaveBeenCalled();
  expect(doubles.analytics).not.toHaveBeenCalled();
  expect(doubles.exchange).toHaveBeenCalledTimes(1);
});
it('does not start OAuth signup when local pending cookie fails after a valid native exchange', async () => {
  jar.set('nx_oauth', JSON.stringify(attempt));
  set.mockImplementationOnce(() => {
    throw new Error('synthetic cookie failure');
  });
  doubles.exchange.mockImplementationOnce((_path, options) => {
    (options as { onHeaders: (headers: Headers) => void }).onHeaders(
      new Headers({ 'content-type': 'application/json' }),
    );
    return Promise.resolve({
      status: 'SIGNUP_REQUIRED',
      newDevice: false,
      reactivated: false,
      signup: {
        ticket: 'synthetic-ticket',
        email: 'fixture@example.invalid',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
    });
  });
  const result = await callback({ code: 'synthetic-code', state: attempt.state });
  expect(result.headers.get('location')).toBe(origin + '/login?oauth=SESSION_NOT_PERSISTED');
  expectAttemptCleared();
  expect(jar.size).toBe(0);
  expect(doubles.analytics).not.toHaveBeenCalled();
  expect(doubles.exchange).toHaveBeenCalledTimes(1);
});
