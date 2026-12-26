import { expect, it } from 'vitest';
import { confirmedLoginReceipt } from './login-receipts';
const now = Date.parse('2026-12-27T00:00:00Z');
const expiresAt = '2026-12-27T00:05:00.123456789Z';
const tokens = {
  tokenType: 'Bearer',
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
  expiresIn: 900,
  accessTokenExpiresAt: '2026-12-27T00:15:00Z',
  refreshTokenExpiresAt: '2027-01-01T00:00:00Z',
  sessionId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210',
};
const auth = { status: 'AUTHENTICATED', newDevice: true, reactivated: false, tokens };
const mfa = {
  status: 'MFA_REQUIRED',
  newDevice: false,
  reactivated: false,
  mfa: { mfaTicket: 'synthetic-mfa', methods: ['webauthn', 'recovery-code'], expiresAt },
};
const device = {
  status: 'DEVICE_VERIFICATION_REQUIRED',
  newDevice: true,
  reactivated: false,
  deviceVerification: {
    deviceTicket: 'synthetic-device',
    channel: 'SMS',
    destinationHint: '+10•••••0000',
    expiresAt,
  },
};
it('keeps authenticated, exact factor-only and exact device-only outcomes separate', () => {
  expect(confirmedLoginReceipt(auth, now)).toEqual(auth);
  expect(confirmedLoginReceipt(mfa, now)).toEqual({
    status: 'MFA_REQUIRED',
    mfa: { ticket: 'synthetic-mfa', methods: ['webauthn', 'recovery-code'], expiresAt },
  });
  expect(confirmedLoginReceipt(device, now)).toEqual({
    status: 'DEVICE_VERIFICATION_REQUIRED',
    device: {
      ticket: 'synthetic-device',
      channel: 'SMS',
      destinationHint: '+10•••••0000',
      expiresAt,
    },
  });
});
it('rejects contradictory, partial, expired and unsupported outcomes without falling through to a session', () => {
  for (const mismatch of [
    null,
    [],
    {},
    { status: 'AUTHENTICATED', tokens },
    { ...auth, tokens: { accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' } },
    { ...auth, mfa: mfa.mfa },
    { ...auth, signup: {} },
    { ...mfa, tokens },
    { ...mfa, mfa: { ...mfa.mfa, methods: [] } },
    { ...mfa, mfa: { ...mfa.mfa, methods: ['recovery-code'] } },
    { ...mfa, mfa: { ...mfa.mfa, methods: ['webauthn', 'webauthn'] } },
    { ...mfa, mfa: { ...mfa.mfa, methods: ['unknown'] } },
    { ...mfa, mfa: { ...mfa.mfa, expiresAt: '2026-12-26T23:59:59Z' } },
    { ...device, tokens },
    { ...device, deviceVerification: { ...device.deviceVerification, channel: 'UNKNOWN' } },
    { ...device, deviceVerification: { ...device.deviceVerification, destinationHint: '' } },
  ])
    expect(confirmedLoginReceipt(mismatch, now)).toBeNull();
});
