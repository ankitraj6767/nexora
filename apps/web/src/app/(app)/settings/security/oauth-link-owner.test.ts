import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  token: vi.fn(),
  cookies: vi.fn(),
  headers: vi.fn(),
  save: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token, cookieSecure: () => false }));
vi.mock('next/headers', () => ({ headers: mocks.headers, cookies: mocks.cookies }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { beginConnect, disconnect } from './security-actions';
import { passkeyBinding } from './passkey-session';
import { readLinkAuthorization } from '@/lib/oauth-link-receipts';
const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const token = (session = sid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: user, sid: session })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const own = { isSelf: true, userId: user };
const status = {
  providers: ['GOOGLE', 'APPLE'],
  connected: [],
  hasPassword: true,
  confirmWith: 'password',
};
const fixtureNonce = 'N'.repeat(43);
const origin = 'http://localhost:3000';
const start = Date.parse('2026-12-26T00:00:00Z');
const redirect = origin + '/oauth/google/callback';
const state = 'fixture-state';
const challenge = 'fixture-challenge';
function receipt(
  provider: 'google' | 'apple',
  redirect: string,
  state: string,
  challenge: string,
  at: number,
) {
  const endpoint = 'http://127.0.0.1:18091/' + provider + '/authorize';
  const params = new URLSearchParams({
    client_id: 'fixture-client',
    redirect_uri: redirect,
    response_type: 'code',
    state,
    nonce: fixtureNonce,
    ...(provider === 'google'
      ? {
          scope: 'openid email profile',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          prompt: 'select_account',
        }
      : { scope: 'name email', response_mode: 'form_post' }),
  });
  return {
    authorizationUrl: endpoint + '?' + params.toString(),
    nonce: fixtureNonce,
    expiresAt: new Date(at + 600000).toISOString(),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
  mocks.headers.mockResolvedValue(
    new Headers({ host: 'localhost:3000', 'x-forwarded-proto': 'http' }),
  );
  mocks.cookies.mockResolvedValue({ set: mocks.save });
});
it('matches synthetic receipt, rejects wrong provider/state/challenge/nonces/expiry and untrusted endpoint', () => {
  const valid = receipt('google', redirect, state, challenge, start);
  expect(readLinkAuthorization(valid, 'google', redirect, state, challenge, start, start)).toEqual(
    valid,
  );
  for (const value of [
    {
      ...valid,
      authorizationUrl: valid.authorizationUrl.replace('/google/authorize', '/apple/authorize'),
    },
    { ...valid, authorizationUrl: valid.authorizationUrl + ' &state=duplicate' },
    {
      ...valid,
      authorizationUrl: valid.authorizationUrl.replace('127.0.0.1:18091', 'different.example'),
    },
    { ...valid, authorizationUrl: valid.authorizationUrl.replace('fixture-state', 'different') },
    {
      ...valid,
      authorizationUrl: valid.authorizationUrl.replace('fixture-challenge', 'different'),
    },
    { ...valid, nonce: 'X'.repeat(43) },
    { ...valid, expiresAt: new Date(start).toISOString() },
  ])
    expect(
      readLinkAuthorization(value, 'google', redirect, state, challenge, start, start),
    ).toBeNull();
});
it('withholds any link or unlink from stale own session before dispatch', async () => {
  mocks.token.mockResolvedValue(token(other));
  expect(await beginConnect(user, binding, 'google', undefined)).toMatchObject({ ok: false });
  expect(await disconnect(user, binding, 'google', 'old-link', undefined)).toMatchObject({
    ok: false,
  });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});
it('withholds unlink of a changed provider identity', async () => {
  mocks.api
    .mockResolvedValueOnce(own)
    .mockImplementationOnce((_path, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve({
        ...status,
        connected: [{ provider: 'GOOGLE', email: null, linkedAt: '2026-12-26T00:00:00Z' }],
      });
    });
  expect(await disconnect(user, binding, 'google', 'old-link', undefined)).toEqual({
    ok: false,
    code: 'LINK_STATE_CHANGED',
  });
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
it.each([true, false])(
  'saves a correlated owner-bound attempt only on complete receipt (valid %s)',
  async (valid) => {
    mocks.api
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce(status)
      .mockImplementationOnce(
        (
          _path: string,
          options: {
            body: { redirectUri: string; state: string; codeChallenge: string };
            onHeaders: (headers: Headers) => void;
          },
        ) => {
          options.onHeaders(
            new Headers(
              valid
                ? { 'content-type': 'application/json' }
                : { 'content-type': 'application/json', 'content-range': 'bytes 0-5/100' },
            ),
          );
          return Promise.resolve(
            receipt(
              'google',
              options.body.redirectUri,
              options.body.state,
              options.body.codeChallenge,
              Date.now(),
            ),
          );
        },
      );
    const result = await beginConnect(user, binding, 'google', 'fixture-password');
    expect(result.ok).toBe(valid);
    expect(mocks.api).toHaveBeenNthCalledWith(
      3,
      '/api/v1/auth/oauth/google/link/authorize',
      expect.objectContaining({
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      }),
    );
    if (valid) {
      expect(result.url).toContain('127.0.0.1:18091/google/authorize?');
      expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
        'nx_oauth',
        expect.stringContaining('"linkOwner":' + JSON.stringify({ userId: user, binding })),
        expect.objectContaining({ httpOnly: true }),
      );
    } else expect(mocks.save).not.toHaveBeenCalled();
  },
);
