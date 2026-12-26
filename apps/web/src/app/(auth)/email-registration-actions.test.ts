import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  setSession: vi.fn(),
  redirect: vi.fn(),
  readInvite: vi.fn(),
  clearInvite: vi.fn(),
  analytics: vi.fn(),
  destination: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', async (original) => ({
  ...(await original<typeof import('@/lib/session')>()),
  setSession: mocks.setSession,
}));
vi.mock('@/lib/invite-cookie', () => ({
  readInviteToken: mocks.readInvite,
  clearInviteToken: mocks.clearInvite,
  setInviteToken: vi.fn(),
}));
vi.mock('@/lib/analytics/pending', () => ({ queueAnalyticsEvent: mocks.analytics }));
vi.mock('@/lib/onboarding-session', () => ({
  signupOnboardingDestination: mocks.destination,
  returningOnboardingDestination: vi.fn(),
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: vi.fn(),
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
import { api, ApiError } from '@/lib/api';
import { register, resendVerification, verifyEmail } from './actions';
const exact = { method: 'POST', anonymous: true, noRetry: true, rejectRedirect: true };
const email = 'fixture@Example.invalid';
const code = '000000';
const redirect = new Error('synthetic redirect');
const verifyLink = '/verify?email=' + encodeURIComponent(email);
const pending = {
  destinationHint: 'f*****e@Example.invalid',
  channel: 'EMAIL',
  validForSeconds: 1800,
};
const session = {
  tokenType: 'Bearer',
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
  expiresIn: 900,
  accessTokenExpiresAt: '2027-01-01T00:15:00.123456789Z',
  refreshTokenExpiresAt: '2027-01-02T00:00:00Z',
  sessionId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210',
};
function form(fields: Record<string, string>): FormData {
  const value = new FormData();
  Object.entries(fields).forEach(([key, field]) => value.set(key, field));
  return value;
}
const signup = () =>
  form({
    handle: 'syntheticfixture',
    displayName: 'Synthetic Fixture',
    email,
    password: 'synthetic-fixture-password',
    birthDate: '1990-01-01',
    countryCode: 'IN',
  });
const verify = () => form({ email, code });
const resend = () => form({ email });
function whole(
  value: unknown,
  headers: Headers = new Headers({ 'content-type': 'application/json' }),
) {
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
  mocks.readInvite.mockResolvedValue('synthetic-invite');
  mocks.setSession.mockResolvedValue(true);
  mocks.destination.mockResolvedValue('/onboarding');
});
describe('email registration exact native challenge', () => {
  it('clears the pending invite only after exact uniform 202 target/channel receipt and enters verification', async () => {
    mocks.api.mockImplementationOnce(whole(pending));
    await expect(register({}, signup())).rejects.toBe(redirect);
    expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/auth/register',
      expect.objectContaining({
        ...exact,
        expectedStatus: 202,
        body: {
          handle: 'syntheticfixture',
          displayName: 'Synthetic Fixture',
          email,
          password: 'synthetic-fixture-password',
          birthDate: '1990-01-01',
          countryCode: 'IN',
          inviteToken: 'synthetic-invite',
        },
      }),
    );
    expect(mocks.clearInvite).toHaveBeenCalledTimes(1);
    expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('registration_started', {
      method: 'email',
    });
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(verifyLink);
    expect(mocks.setSession).not.toHaveBeenCalled();
  });
  it.each([200, 204, 408, 503])(
    'retires unconfirmed HTTP %s without clearing invite or replaying',
    async (status) => {
      mocks.api.mockRejectedValue(new ApiError(status, undefined, 'synthetic unconfirmed receipt'));
      const result = await register({}, signup());
      expect(result).toMatchObject({ code: 'REGISTRATION_REVIEW', next: verifyLink });
      expect(await register(result, signup())).toEqual(result);
      expect(mocks.api).toHaveBeenCalledTimes(1);
      expect(mocks.clearInvite).not.toHaveBeenCalled();
      expect(mocks.analytics).not.toHaveBeenCalled();
      expect(mocks.redirect).not.toHaveBeenCalled();
    },
  );
  it.each([
    { ...pending, destinationHint: 'f*****e@Other.invalid' },
    { ...pending, channel: 'SMS' },
    null,
  ])('retains the original invite and never claims malformed receipt', async (body) => {
    mocks.api.mockImplementationOnce(whole(body));
    expect(await register({}, signup())).toMatchObject({
      code: 'REGISTRATION_REVIEW',
      next: verifyLink,
    });
    expect(mocks.clearInvite).not.toHaveBeenCalled();
  });
  it('keeps correction of an explicit native refusal available', async () => {
    mocks.api.mockRejectedValue(
      new ApiError(
        400,
        { error: { code: 'VALIDATION_FAILED', message: 'Correct the details' } },
        '',
      ),
    );
    expect(await register({}, signup())).toEqual({
      code: 'VALIDATION_FAILED',
      error: 'Correct the details',
    });
    expect(mocks.clearInvite).not.toHaveBeenCalled();
  });
});
describe('email verification exact native session', () => {
  it('requires a complete 200 flat receipt, stores only native session tokens and starts genuine onboarding', async () => {
    mocks.api.mockImplementationOnce(whole(session));
    await expect(verifyEmail({}, verify())).rejects.toBe(redirect);
    expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/auth/verify-email',
      expect.objectContaining({ ...exact, expectedStatus: 200, body: { email, code } }),
    );
    expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
    });
    expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('registration_completed', {
      method: 'email',
    });
    expect(mocks.destination).toHaveBeenCalledTimes(1);
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/onboarding');
  });
  it.each([
    { accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' },
    { ...session, sessionId: 'wrong' },
    null,
  ])('does not claim verification from malformed token receipt', async (body) => {
    mocks.api.mockImplementationOnce(whole(body));
    const result = await verifyEmail({}, verify());
    expect(result).toMatchObject({ code: 'VERIFICATION_REVIEW', next: verifyLink });
    expect(await verifyEmail(result, verify())).toEqual(result);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.setSession).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
    expect(mocks.destination).not.toHaveBeenCalled();
  });
  it('refuses mismatched status or non-JSON response without treating code as reusable', async () => {
    mocks.api
      .mockRejectedValueOnce(new ApiError(202, undefined, 'unconfirmed'))
      .mockImplementationOnce(whole(session, new Headers({ 'content-type': 'text/html' })));
    expect(await verifyEmail({}, verify())).toMatchObject({ code: 'VERIFICATION_REVIEW' });
    expect(await verifyEmail({}, verify())).toMatchObject({ code: 'VERIFICATION_REVIEW' });
    expect(mocks.setSession).not.toHaveBeenCalled();
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
  it('keeps exact native verified outcome distinct from local cookie persistence failure', async () => {
    mocks.api.mockImplementationOnce(whole(session));
    mocks.setSession.mockResolvedValueOnce(false);
    const result = await verifyEmail({}, verify());
    expect(result).toMatchObject({ code: 'VERIFICATION_REVIEW' });
    expect(result.error).toMatch(/verified/i);
    expect(result.next).toBeUndefined();
    expect(await verifyEmail(result, verify())).toEqual(result);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.analytics).not.toHaveBeenCalled();
    expect(mocks.destination).not.toHaveBeenCalled();
  });
  it('rejects invalid local six-digit code without sending a request', async () => {
    expect(await verifyEmail({}, form({ email, code: 'synthetic-invalid' }))).toMatchObject({
      error: 'Enter the six-digit code from your email.',
    });
    expect(mocks.api).not.toHaveBeenCalled();
  });
});
describe('uniform verification resend', () => {
  it('announces only exact native 202 for the submitted masked email', async () => {
    mocks.api.mockImplementationOnce(whole(pending));
    expect((await resendVerification({}, resend())).notice).toMatch(/if that address/i);
    expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/auth/resend-verification',
      expect.objectContaining({ ...exact, expectedStatus: 202, body: { email } }),
    );
  });
  it('retires ambiguous resend without another automatic or same-form request', async () => {
    mocks.api.mockImplementationOnce(whole({ ...pending, destinationHint: 'wrong' }));
    const result = await resendVerification({}, resend());
    expect(result).toMatchObject({ code: 'VERIFICATION_REVIEW', next: verifyLink });
    expect(result.notice).toBeUndefined();
    expect(await resendVerification(result, resend())).toEqual(result);
    expect(mocks.api).toHaveBeenCalledTimes(1);
  });
});
