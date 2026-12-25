import { describe, expect, it, vi } from 'vitest';
import { readSecuritySettings } from './security-read';

const MFA = '/api/v1/auth/mfa';
const META = '/api/v1/meta/config';
const PASSKEYS = '/api/v1/auth/webauthn/credentials';
const PHONE = '/api/v1/auth/contact/phone';
const CONNECTED = '/api/v1/auth/oauth';
const status = {
  totpEnrolled: true,
  recoveryCodesRemaining: 4,
  webauthnCredentials: 1,
  webauthnAvailable: true,
};
const key = {
  id: '0191bedb-95c0-7000-8000-000000000001',
  label: null,
  backedUp: false,
  userVerificationCapable: true,
  createdAt: '2026-11-29T00:00:00Z',
};
const phone = {
  available: true,
  confirmWith: 'step-up',
  number: null,
  allowedPrefixes: ['+91'],
};
const connected = {
  providers: ['GOOGLE'],
  connected: [],
  confirmWith: 'step-up',
  hasPassword: true,
};

function fixture(overrides: Record<string, unknown> = {}) {
  const rows: Record<string, unknown> = {
    [MFA]: status,
    [META]: { capabilities: { webauthn: true } },
    [PASSKEYS]: [key],
    [PHONE]: phone,
    [CONNECTED]: connected,
    ...overrides,
  };
  return vi.fn((path: string, _options?: { anonymous: true }) => {
    const row = rows[path];
    return row instanceof Error ? Promise.reject(row) : Promise.resolve(row);
  });
}

describe('security settings reads', () => {
  it('preserves confirmed data and uses anonymous deployment metadata only for capabilities', async () => {
    const read = fixture();
    expect(await readSecuritySettings(read)).toEqual({
      kind: 'ready',
      mfa: status,
      factors: { code: true, passkey: true },
      passkeys: { kind: 'ready', value: [key] },
      phone: { kind: 'ready', value: phone },
      connected: { kind: 'ready', value: connected },
    });
    expect(read).toHaveBeenCalledWith(META, { anonymous: true });
    for (const path of [MFA, PASSKEYS, PHONE, CONNECTED]) {
      expect(read).toHaveBeenCalledWith(path);
    }
  });

  it('isolates phone errors and preserves connected-account data', async () => {
    const result = await readSecuritySettings(fixture({ [PHONE]: new Error('request failed') }));
    expect(result).toMatchObject({
      kind: 'ready',
      phone: { kind: 'unavailable' },
      passkeys: { kind: 'ready', value: [key] },
      connected: { kind: 'ready', value: connected },
    });
  });

  it('isolates connected-account errors and distinguishes a valid empty phone from an unreadable one', async () => {
    const result = await readSecuritySettings(
      fixture({ [CONNECTED]: new Error('request failed') }),
    );
    expect(result).toMatchObject({
      kind: 'ready',
      phone: { kind: 'ready', value: phone },
      connected: { kind: 'unavailable' },
    });
  });

  it('does not treat a failed inventory as no enrolled key or hide other confirmed sections', async () => {
    expect(
      await readSecuritySettings(
        fixture({
          [MFA]: { ...status, recoveryCodesRemaining: 0, totpEnrolled: false },
          [PASSKEYS]: new Error('request failed'),
        }),
      ),
    ).toMatchObject({
      kind: 'ready',
      factors: { code: false, passkey: true },
      passkeys: { kind: 'unavailable' },
      phone: { kind: 'ready' },
      connected: { kind: 'ready' },
    });
  });

  it.each([[], [key, key], [null], undefined])(
    'does not confirm inconsistent or unavailable passkey inventory (%j)',
    async (inventory) => {
      expect(await readSecuritySettings(fixture({ [PASSKEYS]: inventory }))).toMatchObject({
        kind: 'ready',
        passkeys: { kind: 'unavailable' },
      });
    },
  );

  it('shows an empty key list only when zero enrolled keys was also confirmed', async () => {
    expect(
      await readSecuritySettings(
        fixture({ [MFA]: { ...status, webauthnCredentials: 0 }, [PASSKEYS]: [] }),
      ),
    ).toMatchObject({
      kind: 'ready',
      passkeys: { kind: 'ready', value: [] },
      factors: { code: true, passkey: false },
    });
  });

  it('does not query a credentials inventory when the deployment flag is explicitly disabled', async () => {
    const read = fixture({ [META]: { capabilities: { webauthn: false } } });
    expect(await readSecuritySettings(read)).toMatchObject({
      kind: 'ready',
      passkeys: { kind: 'disabled' },
      factors: { code: true, passkey: false },
    });
    expect(read).not.toHaveBeenCalledWith(PASSKEYS);
  });

  it('distinguishes unreadable capability from known disabled and withholds uncertain factor-dependent changes', async () => {
    expect(
      await readSecuritySettings(
        fixture({
          [MFA]: { ...status, recoveryCodesRemaining: 0, totpEnrolled: false },
          [META]: new Error('unavailable'),
        }),
      ),
    ).toMatchObject({ kind: 'ready', factors: null, passkeys: { kind: 'unavailable' } });
  });

  it('keeps a verified authenticator code usable when passkey capability cannot be confirmed', async () => {
    expect(await readSecuritySettings(fixture({ [META]: { capabilities: {} } }))).toMatchObject({
      kind: 'ready',
      factors: { code: true, passkey: false },
      passkeys: { kind: 'unavailable' },
    });
  });

  it.each([null, {}, { ...status, recoveryCodesRemaining: -1 }, new Error('status unavailable')])(
    'does not infer factors or read dependent settings when native MFA status is unavailable (%j)',
    async (mfa) => {
      const read = fixture({ [MFA]: mfa });
      expect(await readSecuritySettings(read)).toEqual({ kind: 'mfaUnavailable' });
      expect(read.mock.calls).toEqual([[MFA]]);
    },
  );

  it('does not choose a password confirmation path for unknown native payloads', async () => {
    const result = await readSecuritySettings(
      fixture({
        [PHONE]: { ...phone, confirmWith: null },
        [CONNECTED]: { ...connected, confirmWith: 'new-method' },
      }),
    );
    expect(result).toMatchObject({
      kind: 'ready',
      phone: { kind: 'unavailable' },
      connected: { kind: 'unavailable' },
      passkeys: { kind: 'ready' },
    });
  });
});

it('never projects a raw number or inconsistent mask from phone status', async () => {
  for (const bad of [
    { ...phone, number: '+919876543210' },
    { ...phone, number: '+91••••••3210', lastDigits: '99' },
    { ...phone, available: false, number: '+91••••••3210' },
  ]) {
    expect(await readSecuritySettings(fixture({ [PHONE]: bad }))).toMatchObject({
      kind: 'ready',
      phone: { kind: 'unavailable' },
    });
  }
});
