import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  setSession: vi.fn(),
  readMfa: vi.fn(),
  setMfa: vi.fn(),
  clearMfa: vi.fn(),
  readDevice: vi.fn(),
  setDevice: vi.fn(),
  clearDevice: vi.fn(),
  next: vi.fn(),
  analytics: vi.fn(),
  redirect: vi.fn(),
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
  readMfaChallenge: mocks.readMfa,
  setMfaChallenge: mocks.setMfa,
  clearMfaChallenge: mocks.clearMfa,
}));
vi.mock('@/lib/device-challenge', () => ({
  readDeviceChallenge: mocks.readDevice,
  setDeviceChallenge: mocks.setDevice,
  clearDeviceChallenge: mocks.clearDevice,
}));
vi.mock('@/lib/onboarding-session', () => ({
  returningOnboardingDestination: mocks.next,
  signupOnboardingDestination: vi.fn(),
}));
vi.mock('@/lib/analytics/pending', () => ({ queueAnalyticsEvent: mocks.analytics }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: vi.fn(),
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
import { ApiError, api } from '@/lib/api';
import {
  completeDeviceVerification,
  completeMfa,
  finishPasskeySignIn,
  resendDeviceCode,
  signIn,
} from './actions';
const exact = {
  method: 'POST',
  anonymous: true,
  noRetry: true,
  rejectRedirect: true,
  expectedStatus: 200,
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
const auth = { status: 'AUTHENTICATED', newDevice: true, reactivated: false, tokens };
const expiry = () => new Date(Date.now() + 300_000).toISOString();
const currentDevice = () => ({
  ticket: 'synthetic-device',
  channel: 'SMS',
  destinationHint: '+10•••••0000',
  expiresAt: expiry(),
});
const device = (ticket = 'synthetic-device') => ({
  status: 'DEVICE_VERIFICATION_REQUIRED',
  newDevice: true,
  reactivated: false,
  deviceVerification: {
    deviceTicket: ticket,
    channel: 'EMAIL',
    destinationHint: 'f*****e@example.invalid',
    expiresAt: expiry(),
  },
});
const redirect = new Error('synthetic redirect');
function form(fields: Record<string, string>) {
  const value = new FormData();
  Object.entries(fields).forEach(([key, field]) => value.set(key, field));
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
  mocks.readMfa.mockResolvedValue({
    ticket: 'synthetic-mfa',
    methods: ['totp'],
    expiresAt: expiry(),
  });
  mocks.readDevice.mockResolvedValue(currentDevice());
  mocks.next.mockResolvedValue('/feed');
});
it('password first factor only applies an exact native 200 outcome, preserving actual MFA methods', async () => {
  const expiresAt = expiry();
  mocks.api.mockImplementationOnce(
    whole({
      status: 'MFA_REQUIRED',
      newDevice: false,
      reactivated: false,
      mfa: { mfaTicket: 'synthetic-mfa', methods: ['webauthn'], expiresAt },
    }),
  );
  await expect(
    signIn({}, form({ identifier: 'fixture@example.invalid', password: 'synthetic-password' })),
  ).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/login',
    expect.objectContaining({
      ...exact,
      body: { identifier: 'fixture@example.invalid', password: 'synthetic-password' },
    }),
  );
  expect(mocks.setMfa).toHaveBeenCalledExactlyOnceWith({
    ticket: 'synthetic-mfa',
    methods: ['webauthn'],
    expiresAt,
  });
  expect(mocks.setSession).not.toHaveBeenCalled();
  expect(mocks.analytics).not.toHaveBeenCalled();
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login/mfa');
});
it('malformed password outcome cannot mount a factor or local session', async () => {
  mocks.api.mockImplementationOnce(whole(null));
  expect(
    await signIn(
      {},
      form({ identifier: 'fixture@example.invalid', password: 'synthetic-password' }),
    ),
  ).toMatchObject({ code: 'UNEXPECTED_LOGIN_STATUS' });
  expect(mocks.setSession).not.toHaveBeenCalled();
  expect(mocks.setMfa).not.toHaveBeenCalled();
  expect(mocks.setDevice).not.toHaveBeenCalled();
});
it('exact authenticator verification stores the complete native session and clears consumed challenge', async () => {
  mocks.api.mockImplementationOnce(whole(auth));
  await expect(completeMfa({}, form({ code: '000000' }))).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/mfa',
    expect.objectContaining({ ...exact, body: { mfaTicket: 'synthetic-mfa', code: '000000' } }),
  );
  expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
  expect(mocks.clearMfa).toHaveBeenCalledTimes(1);
  expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('login_completed', { mfaUsed: true });
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/feed');
});
it('explicit wrong authenticator code leaves native challenge usable, but unknown receipt retires it', async () => {
  mocks.api
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'OTP_INVALID', message: 'Wrong code' } }, ''),
    )
    .mockImplementationOnce(whole({ ...auth, tokens: {} }));
  expect(await completeMfa({}, form({ code: '000000' }))).toEqual({
    code: 'OTP_INVALID',
    error: 'Wrong code',
  });
  expect(mocks.clearMfa).not.toHaveBeenCalled();
  const result = await completeMfa({}, form({ code: '000000' }));
  expect(result).toMatchObject({ code: 'LOGIN_REVIEW' });
  expect(await completeMfa(result, form({ code: '000000' }))).toEqual(result);
  expect(mocks.api).toHaveBeenCalledTimes(2);
  expect(mocks.clearMfa).toHaveBeenCalledTimes(1);
  expect(mocks.setSession).not.toHaveBeenCalled();
});
it('exact device verification requires native authenticated result, not merely a challenge or token fragment', async () => {
  mocks.api.mockImplementationOnce(whole(auth));
  await expect(completeDeviceVerification({}, form({ code: '000000' }))).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/login/device/verify',
    expect.objectContaining({
      ...exact,
      body: { deviceTicket: 'synthetic-device', code: '000000' },
    }),
  );
  expect(mocks.clearDevice).toHaveBeenCalledTimes(1);
  expect(mocks.setSession).toHaveBeenCalledTimes(1);
});
it('unknown device verification outcome retires local code without replay', async () => {
  mocks.api.mockImplementationOnce(whole(device()));
  const result = await completeDeviceVerification({}, form({ code: '000000' }));
  expect(result).toMatchObject({ code: 'LOGIN_REVIEW' });
  expect(await completeDeviceVerification(result, form({ code: '000000' }))).toEqual(result);
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(mocks.clearDevice).toHaveBeenCalledTimes(1);
  expect(mocks.setSession).not.toHaveBeenCalled();
});
it('device resend acknowledges only same current ticket and complete native destination/expiry stored locally', async () => {
  const response = device();
  mocks.api.mockImplementationOnce(whole(response));
  expect(await resendDeviceCode({})).toEqual({ notice: 'A new code is on its way.' });
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/login/device/resend',
    expect.objectContaining({ ...exact, body: { deviceTicket: 'synthetic-device' } }),
  );
  expect(mocks.setDevice).toHaveBeenCalledExactlyOnceWith({
    ticket: 'synthetic-device',
    channel: 'EMAIL',
    destinationHint: 'f*****e@example.invalid',
    expiresAt: response.deviceVerification.expiresAt,
  });
});
it('mismatched resend ticket or failed local cookie never invents a ready new code', async () => {
  mocks.api
    .mockImplementationOnce(whole(device('other-synthetic-ticket')))
    .mockImplementationOnce(whole(device()));
  mocks.setDevice.mockResolvedValueOnce(false);
  const first = await resendDeviceCode({});
  const second = await resendDeviceCode({});
  expect(first).toMatchObject({ code: 'LOGIN_REVIEW' });
  expect(second).toMatchObject({ code: 'LOGIN_REVIEW' });
  expect(first.notice).toBeUndefined();
  expect(second.notice).toBeUndefined();
  expect(await resendDeviceCode(first)).toEqual(first);
  expect(mocks.api).toHaveBeenCalledTimes(2);
  expect(mocks.setDevice).toHaveBeenCalledTimes(1);
  expect(mocks.clearDevice).toHaveBeenCalledTimes(2);
});
it('pending passkey completion requires exact receipt and retires ambiguous assertion, no repeated ceremony', async () => {
  mocks.api.mockImplementationOnce(whole(auth));
  await expect(finishPasskeySignIn('synthetic-assertion')).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/webauthn/assertion',
    expect.objectContaining({
      ...exact,
      body: { mfaTicket: 'synthetic-mfa', response: 'synthetic-assertion' },
    }),
  );
  mocks.api.mockRejectedValueOnce(new Error('synthetic lost response'));
  expect(await finishPasskeySignIn('synthetic-assertion')).toMatchObject({ code: 'LOGIN_REVIEW' });
  expect(mocks.setSession).toHaveBeenCalledTimes(1);
  expect(mocks.clearMfa).toHaveBeenCalledTimes(2);
  expect(mocks.analytics).toHaveBeenCalledTimes(1);
});
