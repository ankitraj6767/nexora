import { expect, it } from 'vitest';
import { confirmedPasskeyLoginOptions } from './passkey-login-receipts';
const native = {
  challenge: 'A'.repeat(43),
  rpId: 'example.invalid',
  timeoutMs: 60_000,
  allowCredentials: [],
  userVerification: 'required',
};
const enrolled = [{ id: 'AA', transports: ['internal', 'hybrid'] }];
it('requires the exact discoverable passwordless contract and current native mandatory UV', () => {
  expect(confirmedPasskeyLoginOptions(native, 'passwordless')).toEqual(native);
  expect(
    confirmedPasskeyLoginOptions({ ...native, rpId: 'localhost' }, 'passwordless'),
  ).not.toBeNull();
  expect(
    confirmedPasskeyLoginOptions({ ...native, userVerification: 'preferred' }, 'passwordless'),
  ).toBeNull();
  expect(
    confirmedPasskeyLoginOptions({ ...native, allowCredentials: enrolled }, 'passwordless'),
  ).toBeNull();
});
it('preserves native MFA allow-list and both supported configured UV values, without converting to passwordless', () => {
  const mfa = { ...native, allowCredentials: enrolled };
  expect(confirmedPasskeyLoginOptions(mfa, 'mfa')).toEqual(mfa);
  expect(confirmedPasskeyLoginOptions({ ...mfa, userVerification: 'preferred' }, 'mfa')).toEqual({
    ...mfa,
    userVerification: 'preferred',
  });
  expect(confirmedPasskeyLoginOptions(native, 'mfa')).toBeNull();
  expect(
    confirmedPasskeyLoginOptions({ ...mfa, userVerification: 'discouraged' }, 'mfa'),
  ).toBeNull();
});
it('rejects malformed challenge, RP, timeout, unknown or duplicate credentials and transport metadata', () => {
  for (const malformed of [
    null,
    {},
    { ...native, challenge: 'not-a-32-byte-challenge' },
    { ...native, challenge: 'A'.repeat(42) + 'B' },
    { ...native, rpId: 'https://example.invalid/path' },
    { ...native, rpId: 'bad..invalid' },
    { ...native, timeoutMs: 0 },
    { ...native, timeoutMs: 0x100000000 },
    { ...native, timeoutMs: '60000' },
  ])
    expect(confirmedPasskeyLoginOptions(malformed, 'passwordless')).toBeNull();
  for (const list of [
    [{ id: 'A', transports: [] }],
    [{ id: 'AB', transports: [] }],
    [{ id: 'AA', transports: ['unknown'] }],
    [{ id: 'AA', transports: ['usb', 'usb'] }],
    [...enrolled, ...enrolled],
  ])
    expect(confirmedPasskeyLoginOptions({ ...native, allowCredentials: list }, 'mfa')).toBeNull();
});
