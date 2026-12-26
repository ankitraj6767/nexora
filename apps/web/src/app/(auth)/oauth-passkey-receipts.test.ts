import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  setSession: vi.fn(),
  signup: vi.fn(),
  next: vi.fn(),
  pending: vi.fn(),
  clearPending: vi.fn(),
  invite: vi.fn(),
  clearInvite: vi.fn(),
  redirect: vi.fn(),
  analytics: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', async (original) => ({
  ...(await original<typeof import('@/lib/session')>()),
  setSession: mocks.setSession,
}));
vi.mock('@/lib/onboarding-session', () => ({
  signupOnboardingDestination: mocks.signup,
  returningOnboardingDestination: mocks.next,
}));
vi.mock('@/lib/oauth', () => ({
  readPendingSignup: mocks.pending,
  clearPendingSignup: mocks.clearPending,
}));
vi.mock('@/lib/invite-cookie', () => ({
  readInviteToken: mocks.invite,
  clearInviteToken: mocks.clearInvite,
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: vi.fn(),
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/analytics/pending', () => ({ queueAnalyticsEvent: mocks.analytics }));
import { api, ApiError } from '@/lib/api';
import { completeOAuthSignup } from './oauth-actions';
import { finishPasskeyLogin } from './passkey-login-actions';
const pending = {
  ticket: 'synthetic-ticket',
  email: 'fixture@example.invalid',
  provider: 'google',
};
const tokens = {
  tokenType: 'Bearer',
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
  expiresIn: 900,
  accessTokenExpiresAt: '2027-01-01T00:15:00Z',
  refreshTokenExpiresAt: '2027-01-02T00:00:00Z',
  sessionId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210',
};
const session = { status: 'AUTHENTICATED', newDevice: true, reactivated: false, tokens };
const exact = {
  method: 'POST',
  anonymous: true,
  noRetry: true,
  rejectRedirect: true,
  expectedStatus: 200,
};
const redirect = new Error('synthetic redirect');
function form() {
  const value = new FormData();
  Object.entries({
    handle: 'syntheticfixture',
    displayName: 'Synthetic Fixture',
    birthDate: '1990-01-01',
    countryCode: 'IN',
  }).forEach(([key, field]) => value.set(key, field));
  return value;
}
function whole(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.redirect.mockImplementation(() => {
    throw redirect;
  });
  mocks.setSession.mockResolvedValue(true);
  mocks.signup.mockResolvedValue('/onboarding');
  mocks.next.mockResolvedValue('/feed');
  mocks.pending.mockResolvedValue(pending);
  mocks.invite.mockResolvedValue('synthetic-invite');
});
it('includes the authorized pending invite only in exact native OAuth signup and clears exactly after a real completion', async () => {
  mocks.api.mockImplementationOnce(whole(session));
  await expect(completeOAuthSignup({}, form())).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/oauth/signup',
    expect.objectContaining({
      ...exact,
      body: {
        ticket: pending.ticket,
        handle: 'syntheticfixture',
        displayName: 'Synthetic Fixture',
        birthDate: '1990-01-01',
        countryCode: 'IN',
        inviteToken: 'synthetic-invite',
      },
    }),
  );
  expect(mocks.clearPending).toHaveBeenCalledTimes(1);
  expect(mocks.clearInvite).toHaveBeenCalledTimes(1);
  expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
  expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('registration_completed', {
    method: 'google',
  });
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/onboarding');
});
it('does not clear an invite when no invite was supplied', async () => {
  mocks.invite.mockResolvedValue(undefined);
  mocks.api.mockImplementationOnce(whole(session));
  await expect(completeOAuthSignup({}, form())).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/oauth/signup',
    expect.objectContaining({
      ...exact,
      body: {
        ticket: pending.ticket,
        handle: 'syntheticfixture',
        displayName: 'Synthetic Fixture',
        birthDate: '1990-01-01',
        countryCode: 'IN',
      },
    }),
  );
  expect(mocks.clearInvite).not.toHaveBeenCalled();
});
it.each([
  null,
  { ...session, tokens: { accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' } },
  { ...session, mfa: {} },
])(
  'retires uncertain OAuth signup without clearing supplied invite or replaying the pending credential',
  async (body) => {
    mocks.api.mockImplementationOnce(whole(body));
    const result = await completeOAuthSignup({}, form());
    expect(result).toMatchObject({ code: 'OAUTH_SIGNUP_REVIEW' });
    expect(await completeOAuthSignup(result, form())).toEqual(result);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.clearPending).toHaveBeenCalledTimes(1);
    expect(mocks.clearInvite).not.toHaveBeenCalled();
    expect(mocks.setSession).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
  },
);
it('known native validation refusal keeps the pending signup and invite for correction', async () => {
  mocks.api.mockRejectedValueOnce(
    new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'Correct handle' } }, ''),
  );
  expect(await completeOAuthSignup({}, form())).toEqual({
    code: 'VALIDATION_FAILED',
    error: 'Correct handle',
  });
  expect(mocks.clearPending).not.toHaveBeenCalled();
  expect(mocks.clearInvite).not.toHaveBeenCalled();
});
it('real OAuth signup with failed local session is not reported as still reusable', async () => {
  mocks.api.mockImplementationOnce(whole(session));
  mocks.setSession.mockResolvedValueOnce(false);
  const result = await completeOAuthSignup({}, form());
  expect(result).toMatchObject({ code: 'OAUTH_SIGNUP_REVIEW' });
  expect(await completeOAuthSignup(result, form())).toEqual(result);
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(mocks.clearPending).toHaveBeenCalledTimes(1);
  expect(mocks.clearInvite).toHaveBeenCalledTimes(1);
  expect(mocks.analytics).not.toHaveBeenCalled();
});
it('passwordless passkey uses exact native 200 and full receipt, retaining actual MFA policy and no replay', async () => {
  mocks.api.mockImplementationOnce(whole(session));
  await expect(finishPasskeyLogin('synthetic-assertion')).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/webauthn/login',
    expect.objectContaining({ ...exact, body: { response: 'synthetic-assertion' } }),
  );
  expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
  expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('login_completed', {
    method: 'passkey',
    mfaUsed: true,
  });
});
it('passwordless passkey never stores a malformed or wrong-status receipt', async () => {
  mocks.api
    .mockImplementationOnce(whole({ ...session, tokens: {} }))
    .mockRejectedValueOnce(new ApiError(202, undefined, 'synthetic wrong status'));
  expect(await finishPasskeyLogin('synthetic-assertion')).toMatchObject({
    code: 'UNEXPECTED_LOGIN_STATUS',
  });
  expect(await finishPasskeyLogin('synthetic-assertion')).toMatchObject({
    error: 'synthetic wrong status',
  });
  expect(mocks.setSession).not.toHaveBeenCalled();
  expect(mocks.analytics).not.toHaveBeenCalled();
});
