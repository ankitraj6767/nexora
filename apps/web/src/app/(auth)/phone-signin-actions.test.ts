import { brand } from '@nexora/design-tokens';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  setSession: vi.fn(),
  setMfa: vi.fn(),
  setDevice: vi.fn(),
  redirect: vi.fn(),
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
vi.mock('@/lib/mfa-challenge', () => ({
  setMfaChallenge: mocks.setMfa,
  readMfaChallenge: vi.fn(),
  clearMfaChallenge: vi.fn(),
}));
vi.mock('@/lib/device-challenge', () => ({
  setDeviceChallenge: mocks.setDevice,
  readDeviceChallenge: vi.fn(),
  clearDeviceChallenge: vi.fn(),
}));
vi.mock('@/lib/analytics/pending', () => ({ queueAnalyticsEvent: mocks.analytics }));
vi.mock('@/lib/onboarding-session', () => ({
  returningOnboardingDestination: mocks.destination,
  signupOnboardingDestination: vi.fn(),
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: vi.fn(),
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
import { api, ApiError } from '@/lib/api';
import { requestPhoneSignIn, verifyPhoneSignIn } from './actions';
const phone = '+10000000000';
const code = '000000';
const pending = {
  validFor: 'PT10M',
  notice: `If that number is on a ${brand.name} account, we've texted it a sign-in code.`,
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
const exact = { method: 'POST', anonymous: true, noRetry: true, rejectRedirect: true };
const review = { code: 'PHONE_SIGNIN_REVIEW' };
const redirect = new Error('synthetic redirect');
function form() {
  const value = new FormData();
  value.set('phone', phone);
  value.set('code', code);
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
  mocks.setMfa.mockResolvedValue(true);
  mocks.setDevice.mockResolvedValue(true);
  mocks.destination.mockResolvedValue('/feed');
});
it('uses the frozen full international number and only a native 202 uniform receipt', async () => {
  mocks.api.mockImplementationOnce(whole(pending));
  expect(await requestPhoneSignIn('001 000-000.0000')).toEqual({ ok: true, phone, ...pending });
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/login/phone',
    expect.objectContaining({ ...exact, expectedStatus: 202, body: { phone } }),
  );
  expect(mocks.setSession).not.toHaveBeenCalled();
});
it.each([200, 204, 408, 503])(
  'unexpected HTTP %s stays review-only, never a verified challenge',
  async (status) => {
    mocks.api.mockRejectedValueOnce(new ApiError(status, undefined, 'synthetic unconfirmed'));
    expect(await requestPhoneSignIn(phone)).toMatchObject({ ok: false, ...review });
    expect(mocks.api).toHaveBeenCalledTimes(1);
  },
);
it('malformed notice/duration cannot open code step; explicit rate limit remains a native refusal', async () => {
  mocks.api
    .mockImplementationOnce(whole({ ...pending, notice: 'wrong' }))
    .mockImplementationOnce(whole({ ...pending, validFor: 'PT0S' }))
    .mockRejectedValueOnce(
      new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'Wait' } }, ''),
    );
  expect(await requestPhoneSignIn(phone)).toMatchObject({ ok: false, ...review });
  expect(await requestPhoneSignIn(phone)).toMatchObject({ ok: false, ...review });
  expect(await requestPhoneSignIn(phone)).toEqual({
    ok: false,
    code: 'RATE_LIMITED',
    error: 'Wait',
  });
  expect(mocks.api).toHaveBeenCalledTimes(3);
});
it('exact successful phone verification stores only a real native authenticated session', async () => {
  mocks.api.mockImplementationOnce(whole(session));
  await expect(verifyPhoneSignIn({}, form())).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/login/phone/verify',
    expect.objectContaining({ ...exact, expectedStatus: 200, body: { phone, code } }),
  );
  expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
  expect(mocks.setMfa).not.toHaveBeenCalled();
  expect(mocks.setDevice).not.toHaveBeenCalled();
  expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('login_completed', {
    method: 'phone',
    mfaUsed: false,
  });
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/feed');
});
it('keeps actual MFA-only and device-only outcomes as separate pending challenge cookies', async () => {
  const expiresAt = new Date(Date.now() + 300_000).toISOString();
  mocks.api.mockImplementationOnce(
    whole({
      status: 'MFA_REQUIRED',
      newDevice: false,
      reactivated: false,
      mfa: { mfaTicket: 'synthetic-mfa', methods: ['webauthn'], expiresAt },
    }),
  );
  await expect(verifyPhoneSignIn({}, form())).rejects.toBe(redirect);
  expect(mocks.setMfa).toHaveBeenCalledExactlyOnceWith({
    ticket: 'synthetic-mfa',
    methods: ['webauthn'],
    expiresAt,
  });
  expect(mocks.redirect).toHaveBeenNthCalledWith(1, '/login/mfa');
  mocks.api.mockImplementationOnce(
    whole({
      status: 'DEVICE_VERIFICATION_REQUIRED',
      newDevice: true,
      reactivated: false,
      deviceVerification: {
        deviceTicket: 'synthetic-device',
        channel: 'SMS',
        destinationHint: '+10•••••0000',
        expiresAt,
      },
    }),
  );
  await expect(verifyPhoneSignIn({}, form())).rejects.toBe(redirect);
  expect(mocks.setDevice).toHaveBeenCalledExactlyOnceWith({
    ticket: 'synthetic-device',
    channel: 'SMS',
    destinationHint: '+10•••••0000',
    expiresAt,
  });
  expect(mocks.redirect).toHaveBeenNthCalledWith(2, '/login/device');
  expect(mocks.setSession).not.toHaveBeenCalled();
  expect(mocks.analytics).not.toHaveBeenCalled();
});
it('contradictory or incomplete verification receipt never stores session/challenges or retries consumed code', async () => {
  mocks.api
    .mockImplementationOnce(whole({ ...session, mfa: {} }))
    .mockImplementationOnce(whole(null));
  const first = await verifyPhoneSignIn({}, form());
  const second = await verifyPhoneSignIn({}, form());
  expect(first).toMatchObject({ ...review, next: '/login/phone' });
  expect(second).toMatchObject(review);
  expect(await verifyPhoneSignIn(first, form())).toEqual(first);
  expect(mocks.api).toHaveBeenCalledTimes(2);
  expect(mocks.setSession).not.toHaveBeenCalled();
  expect(mocks.setMfa).not.toHaveBeenCalled();
  expect(mocks.setDevice).not.toHaveBeenCalled();
});
it('known wrong code allows correction but known native login with local cookie failure retires consumed code', async () => {
  mocks.api
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'CODE_INVALID', message: 'Incorrect code' } }, ''),
    )
    .mockImplementationOnce(whole(session));
  expect(await verifyPhoneSignIn({}, form())).toEqual({
    code: 'CODE_INVALID',
    error: 'Incorrect code',
  });
  mocks.setSession.mockResolvedValueOnce(false);
  const result = await verifyPhoneSignIn({}, form());
  expect(result).toMatchObject(review);
  expect(await verifyPhoneSignIn(result, form())).toEqual(result);
  expect(mocks.api).toHaveBeenCalledTimes(2);
  expect(mocks.analytics).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});
