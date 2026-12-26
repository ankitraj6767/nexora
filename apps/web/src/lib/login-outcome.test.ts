import { beforeEach, expect, it, vi } from 'vitest';
import type { LoginResponse } from './types';
const mocks = vi.hoisted(() => ({
  setSession: vi.fn(),
  setMfa: vi.fn(),
  setDevice: vi.fn(),
  next: vi.fn(),
}));
vi.mock('./session', async (original) => ({
  ...(await original<typeof import('./session')>()),
  setSession: mocks.setSession,
}));
vi.mock('./mfa-challenge', () => ({ setMfaChallenge: mocks.setMfa }));
vi.mock('./device-challenge', () => ({ setDeviceChallenge: mocks.setDevice }));
vi.mock('./onboarding-session', () => ({ returningOnboardingDestination: mocks.next }));
import { applyLoginOutcome } from './login-outcome';
const tokens = {
  tokenType: 'Bearer',
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
  expiresIn: 900,
  accessTokenExpiresAt: '2027-01-01T00:15:00Z',
  refreshTokenExpiresAt: '2027-01-02T00:00:00Z',
  sessionId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210',
};
const authenticated = {
  status: 'AUTHENTICATED',
  newDevice: true,
  reactivated: false,
  tokens,
} satisfies LoginResponse;
const expiresAt = () => new Date(Date.now() + 300_000).toISOString();
beforeEach(() => {
  vi.resetAllMocks();
  mocks.setSession.mockResolvedValue(true);
  mocks.setMfa.mockResolvedValue(true);
  mocks.setDevice.mockResolvedValue(true);
  mocks.next.mockResolvedValue('/feed');
});
it('persists only a valid mutually exclusive native authenticated session', async () => {
  expect(await applyLoginOutcome(authenticated)).toEqual({ next: '/feed' });
  expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
  expect(mocks.next).toHaveBeenCalledTimes(1);
  expect(mocks.setMfa).not.toHaveBeenCalled();
  expect(mocks.setDevice).not.toHaveBeenCalled();
});
it('stores only actual supported pending factor or device, never a session', async () => {
  const expiry = expiresAt();
  expect(
    await applyLoginOutcome({
      status: 'MFA_REQUIRED',
      newDevice: false,
      reactivated: false,
      mfa: { mfaTicket: 'synthetic-mfa', methods: ['webauthn'], expiresAt: expiry },
    }),
  ).toEqual({ next: '/login/mfa' });
  expect(mocks.setMfa).toHaveBeenCalledExactlyOnceWith({
    ticket: 'synthetic-mfa',
    methods: ['webauthn'],
    expiresAt: expiry,
  });
  expect(
    await applyLoginOutcome({
      status: 'DEVICE_VERIFICATION_REQUIRED',
      newDevice: true,
      reactivated: false,
      deviceVerification: {
        deviceTicket: 'synthetic-device',
        channel: 'EMAIL',
        destinationHint: 'f*****e@example.invalid',
        expiresAt: expiry,
      },
    }),
  ).toEqual({ next: '/login/device' });
  expect(mocks.setDevice).toHaveBeenCalledExactlyOnceWith({
    ticket: 'synthetic-device',
    channel: 'EMAIL',
    destinationHint: 'f*****e@example.invalid',
    expiresAt: expiry,
  });
  expect(mocks.setSession).not.toHaveBeenCalled();
  expect(mocks.next).not.toHaveBeenCalled();
});
it('rejects null, incomplete and contradictory shapes without any session or ticket write', async () => {
  for (const invalid of [
    null,
    {},
    [],
    { ...authenticated, mfa: { mfaTicket: 'synthetic' } },
    {
      ...authenticated,
      tokens: { accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' },
    },
    {
      status: 'MFA_REQUIRED',
      newDevice: false,
      reactivated: false,
      mfa: { mfaTicket: 'synthetic-mfa', methods: [], expiresAt: expiresAt() },
    },
    {
      status: 'DEVICE_VERIFICATION_REQUIRED',
      newDevice: true,
      reactivated: false,
      deviceVerification: { deviceTicket: 'synthetic-device', channel: 'UNKNOWN' },
    },
  ]) {
    expect(await applyLoginOutcome(invalid)).toMatchObject({
      code: 'UNEXPECTED_LOGIN_STATUS',
    });
  }
  expect(mocks.setSession).not.toHaveBeenCalled();
  expect(mocks.setMfa).not.toHaveBeenCalled();
  expect(mocks.setDevice).not.toHaveBeenCalled();
  expect(mocks.next).not.toHaveBeenCalled();
});
it('does not announce auth or pending challenge navigation if local cookie persistence fails', async () => {
  mocks.setSession.mockResolvedValueOnce(false);
  expect(await applyLoginOutcome(authenticated)).toMatchObject({ code: 'SESSION_NOT_PERSISTED' });
  mocks.setMfa.mockResolvedValueOnce(false);
  expect(
    await applyLoginOutcome({
      status: 'MFA_REQUIRED',
      newDevice: false,
      reactivated: false,
      mfa: { mfaTicket: 'synthetic', methods: ['totp'], expiresAt: expiresAt() },
    }),
  ).toMatchObject({ code: 'SESSION_NOT_PERSISTED' });
  mocks.setDevice.mockRejectedValueOnce(new Error('synthetic local failure'));
  expect(
    await applyLoginOutcome({
      status: 'DEVICE_VERIFICATION_REQUIRED',
      newDevice: true,
      reactivated: false,
      deviceVerification: {
        deviceTicket: 'synthetic-device',
        channel: 'SMS',
        destinationHint: '+10•••••0000',
        expiresAt: expiresAt(),
      },
    }),
  ).toMatchObject({ code: 'SESSION_NOT_PERSISTED' });
  expect(mocks.next).not.toHaveBeenCalled();
});
