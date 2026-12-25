import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), revalidate: vi.fn(), token: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { ApiError } from '@/lib/api';
import { beginPasskeyEnrolment, finishPasskeyEnrolment, removePasskey } from './passkey-actions';
import {
  matchesRegistrationChallenge,
  ownRegistrationOptions,
  readPasskeyReceipt,
} from './passkey-receipts';
import { passkeyBinding } from './passkey-session';

const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const credentialId = '0195cbb9-ec7a-7501-b234-2ed90fd4c213';
const handle = 'fixture_user';
const label = 'Fixture virtual key';
const own = { isSelf: true, userId: user, handle };
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const token = (subject = user, session = sid, iat = 1) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: subject, sid: session, iat })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const challenge = Buffer.alloc(32, 1).toString('base64url');
const options = {
  challenge,
  rpId: 'localhost',
  rpName: 'Fixture',
  userHandle: Buffer.from(user.replace(/-/g, ''), 'hex').toString('base64url'),
  userName: handle,
  userDisplayName: handle,
  algorithms: [-7, -257],
  timeoutMs: 60000,
  excludeCredentials: [],
  userVerification: 'required',
  residentKey: 'preferred',
};
const rawId = Buffer.from('synthetic-id').toString('base64url');
const response = (correlation = challenge) =>
  JSON.stringify({
    id: rawId,
    rawId,
    type: 'public-key',
    response: {
      clientDataJSON: Buffer.from(
        JSON.stringify({ type: 'webauthn.create', challenge: correlation }),
      ).toString('base64url'),
      attestationObject: Buffer.from('synthetic fixture').toString('base64url'),
    },
  });
const receipt = {
  id: credentialId,
  label,
  backedUp: false,
  userVerificationCapable: true,
  createdAt: '2026-12-26T00:00:00Z',
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
});

describe('passkey session and options binding', () => {
  it('binds a stale-view marker to the authenticated session rather than token rotation', () => {
    expect(binding).toMatch(/^[a-f0-9]{64}$/);
    expect(passkeyBinding(token(user, sid, 2), user)).toBe(binding);
    expect(passkeyBinding(token(user, other), user)).not.toBe(binding);
    expect(passkeyBinding(token(other, sid), user)).toBeNull();
    expect(passkeyBinding('bad', user)).toBeNull();
  });
  it('starts one exact owner-bound ceremony only for current session', async () => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(options);
    expect(await beginPasskeyEnrolment(user, binding)).toMatchObject({ ok: true, options });
    expect(mocks.api.mock.calls).toEqual([
      ['/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 }],
      [
        '/api/v1/auth/webauthn/registration/options',
        { ...exact, method: 'POST', boundedJsonBytes: 65536 },
      ],
    ]);
    mocks.api.mockReset();
    mocks.token.mockResolvedValue(token(user, other));
    expect(await beginPasskeyEnrolment(user, binding)).toEqual({
      ok: false,
      code: 'PASSKEY_OWNER_STALE',
    });
    expect(mocks.api).not.toHaveBeenCalled();
  });
  it.each([
    undefined,
    { ...options, userHandle: Buffer.from(other.replace(/-/g, ''), 'hex').toString('base64url') },
    { ...options, userName: 'different' },
    { ...options, challenge: 'bad' },
    { ...options, rpId: 'https://invalid.test' },
    { ...options, timeoutMs: 0 },
    { ...options, algorithms: [] },
  ])('does not hand malformed or foreign options to the authenticator', async (bad) => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await beginPasskeyEnrolment(user, binding)).toEqual({
      ok: false,
      code: 'PASSKEY_BEGIN_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
});

describe('exact enrollment and removal', () => {
  it('correlates the synthetic ceremony and accepts 201 only with exact metadata', async () => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(receipt);
    expect(await finishPasskeyEnrolment(user, binding, challenge, response(), label)).toEqual({
      ok: true,
      credentialId,
    });
    expect(mocks.api).toHaveBeenNthCalledWith(2, '/api/v1/auth/webauthn/registration', {
      ...exact,
      expectedStatus: 201,
      method: 'POST',
      body: { response: response(), label },
    });
    expect(mocks.revalidate).toHaveBeenCalledExactlyOnceWith('/settings/security');
  });
  it('does not finish a different ceremony or after session/owner changes', async () => {
    expect(
      await finishPasskeyEnrolment(
        user,
        binding,
        challenge,
        response(Buffer.alloc(32, 2).toString('base64url')),
        label,
      ),
    ).toEqual({ ok: false, code: 'PASSKEY_INVALID_INPUT' });
    expect(mocks.api).not.toHaveBeenCalled();
    mocks.api.mockResolvedValueOnce({ ...own, userId: other });
    expect(await finishPasskeyEnrolment(user, binding, challenge, response(), label)).toEqual({
      ok: false,
      code: 'PASSKEY_OWNER_STALE',
    });
    expect(mocks.api).toHaveBeenCalledTimes(1);
    mocks.api.mockReset();
    mocks.token.mockResolvedValue(token(user, other));
    expect(await finishPasskeyEnrolment(user, binding, challenge, response(), label)).toEqual({
      ok: false,
      code: 'PASSKEY_OWNER_STALE',
    });
    expect(mocks.api).not.toHaveBeenCalled();
  });
  it.each([
    undefined,
    { ...receipt, id: 'bad' },
    { ...receipt, label: 'wrong' },
    { ...receipt, backedUp: 'false' },
    { ...receipt, createdAt: '2026-02-30T00:00:00Z' },
  ])('does not infer enrollment from malformed 201', async (bad) => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await finishPasskeyEnrolment(user, binding, challenge, response(), label)).toEqual({
      ok: false,
      code: 'PASSKEY_SAVE_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it('requires exact 204 for removal and only explicit step-up may retry', async () => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(undefined);
    expect(await removePasskey(user, binding, credentialId)).toEqual({ ok: true });
    expect(mocks.api).toHaveBeenNthCalledWith(
      2,
      `/api/v1/auth/webauthn/credentials/${credentialId}`,
      {
        ...exact,
        expectedStatus: 204,
        method: 'DELETE',
      },
    );
    mocks.api
      .mockReset()
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(
        new ApiError(403, { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm.' } }, ''),
      );
    expect(await removePasskey(user, binding, credentialId)).toMatchObject({
      ok: false,
      code: 'STEP_UP_REQUIRED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
    mocks.api
      .mockReset()
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(new ApiError(200, undefined, 'wrong status'));
    expect(await removePasskey(user, binding, credentialId)).toEqual({
      ok: false,
      code: 'PASSKEY_REMOVE_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
  it('accepts omitted optional label and checks correlation without persisting a credential', () => {
    expect(readPasskeyReceipt({ ...receipt, label: undefined }, null)).toEqual({
      id: credentialId,
    });
    expect(matchesRegistrationChallenge(response(), challenge)).toBe(true);
    expect(matchesRegistrationChallenge('{}', challenge)).toBe(false);
    expect(
      ownRegistrationOptions({ ...options, residentKey: undefined }, user, handle),
    ).not.toBeNull();
  });
});
