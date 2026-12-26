import { beforeEach, expect, it, vi } from 'vitest';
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
import { startPhoneRegistration, verifyPhoneRegistration } from './actions';
const phone = '+10000000000';
const code = '000000';
const pending = { channel: 'SMS', destinationHint: '+10•••••0000', validForSeconds: 300 };
const session = {
  tokenType: 'Bearer',
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
  expiresIn: 900,
  accessTokenExpiresAt: '2027-01-01T00:15:00.123456789Z',
  refreshTokenExpiresAt: '2027-01-02T00:00:00Z',
  sessionId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210',
};
const exact = { method: 'POST', anonymous: true, noRetry: true, rejectRedirect: true };
const review = { code: 'PHONE_REGISTRATION_REVIEW' };
const redirect = new Error('synthetic redirect');
function form() {
  const value = new FormData();
  Object.entries({
    phone,
    code,
    handle: 'syntheticphone',
    displayName: 'Synthetic Phone',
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
  mocks.readInvite.mockResolvedValue('synthetic-invite');
  mocks.setSession.mockResolvedValue(true);
  mocks.destination.mockResolvedValue('/onboarding');
});
it('uses exact normalized international phone and uniform native masked SMS/202 challenge', async () => {
  mocks.api.mockImplementationOnce(whole(pending));
  expect(await startPhoneRegistration('001 000-000.0000')).toEqual({
    ok: true,
    phone,
    destinationHint: pending.destinationHint,
    validForSeconds: 300,
  });
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/register/phone/start',
    expect.objectContaining({ ...exact, expectedStatus: 202, body: { phoneE164: phone } }),
  );
  expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('registration_started', {
    method: 'phone',
  });
  expect(mocks.clearInvite).not.toHaveBeenCalled();
});
it.each([200, 204, 408, 503])(
  'HTTP %s cannot become a valid SMS registration challenge',
  async (status) => {
    mocks.api.mockRejectedValueOnce(
      new ApiError(status, undefined, 'synthetic unexpected receipt'),
    );
    expect(await startPhoneRegistration(phone)).toMatchObject({ ok: false, ...review });
    expect(mocks.analytics).not.toHaveBeenCalled();
    expect(mocks.api).toHaveBeenCalledTimes(1);
  },
);
it('never opens a challenge with malformed mask/channel/body or guessed country', async () => {
  mocks.api
    .mockImplementationOnce(whole({ ...pending, destinationHint: 'wrong' }))
    .mockImplementationOnce(whole({ ...pending, channel: 'EMAIL' }))
    .mockImplementationOnce(whole(pending, new Headers({ 'content-type': 'text/html' })));
  for (let i = 0; i < 3; i++)
    expect(await startPhoneRegistration(phone)).toMatchObject({ ok: false, ...review });
  expect(await startPhoneRegistration('10000000000')).toEqual({
    ok: false,
    error: 'Enter your phone number with the country code, like +91.',
  });
  expect(mocks.api).toHaveBeenCalledTimes(3);
});
it('preserves an explicit native rate-limit refusal without claiming a message was sent', async () => {
  mocks.api.mockRejectedValueOnce(
    new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'Wait' } }, ''),
  );
  expect(await startPhoneRegistration(phone)).toEqual({
    ok: false,
    code: 'RATE_LIMITED',
    error: 'Wait',
  });
});
it('clears invite only after exact flat native 200 verified account, keeps password optional and stores session', async () => {
  mocks.api.mockImplementationOnce(whole(session));
  await expect(verifyPhoneRegistration({}, form())).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/register/phone/verify',
    expect.objectContaining({
      ...exact,
      expectedStatus: 200,
      body: {
        phone,
        code,
        handle: 'syntheticphone',
        displayName: 'Synthetic Phone',
        birthDate: '1990-01-01',
        country: 'IN',
        inviteToken: 'synthetic-invite',
      },
    }),
  );
  expect(mocks.clearInvite).toHaveBeenCalledTimes(1);
  expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
  });
  expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith('registration_completed', {
    method: 'phone',
  });
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/onboarding');
});
it.each([
  null,
  { accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' },
  { ...session, sessionId: 'invalid' },
])(
  'never claims an account was created or clears invite on malformed verification receipt',
  async (body) => {
    mocks.api.mockImplementationOnce(whole(body));
    const result = await verifyPhoneRegistration({}, form());
    expect(result).toMatchObject({ ...review, next: '/register/phone' });
    expect(await verifyPhoneRegistration(result, form())).toEqual(result);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.clearInvite).not.toHaveBeenCalled();
    expect(mocks.setSession).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
  },
);
it('known verified account with local cookie failure retires creation and offers sign-in rather than repetition', async () => {
  mocks.api.mockImplementationOnce(whole(session));
  mocks.setSession.mockResolvedValueOnce(false);
  const result = await verifyPhoneRegistration({}, form());
  expect(result).toMatchObject(review);
  expect(result.error).toMatch(/account was created/i);
  expect(result.next).toBeUndefined();
  expect(await verifyPhoneRegistration(result, form())).toEqual(result);
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(mocks.clearInvite).toHaveBeenCalledTimes(1);
  expect(mocks.analytics).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});
