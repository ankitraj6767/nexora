import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), token: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token }));
import { ApiError } from '@/lib/api';
import { stepUpWithCode, beginPasskeyStepUp, finishPasskeyStepUp } from './step-up-actions';
import { readStepUpProof, readStepUpOptions, matchesStepUpChallenge } from './step-up-receipts';
import { passkeyBinding } from './passkey-session';

const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const token = (s = sid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: user, sid: s })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const own = { isSelf: true, userId: user };
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const challenge = Buffer.alloc(32, 3).toString('base64url');
const id = Buffer.from('fixture id').toString('base64url');
const options = {
  challenge,
  rpId: 'localhost',
  timeoutMs: 60000,
  allowCredentials: [{ id, transports: ['internal'] }],
  userVerification: 'required',
};
const response = (correlation = challenge) =>
  JSON.stringify({
    id,
    rawId: id,
    type: 'public-key',
    response: {
      clientDataJSON: Buffer.from(
        JSON.stringify({ type: 'webauthn.get', challenge: correlation }),
      ).toString('base64url'),
      signature: Buffer.from('not a real signature').toString('base64url'),
      authenticatorData: Buffer.from('synthetic metadata').toString('base64url'),
    },
  });
const fresh = () => ({ steppedUpAt: new Date().toISOString(), validForSeconds: 900 });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
});

describe('exact step-up proof', () => {
  it('requires current owner scope and an exact fresh 200 receipt', async () => {
    const proof = fresh();
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(proof);
    expect(await stepUpWithCode(user, binding, '123 456')).toEqual({ ok: true, proof });
    expect(mocks.api.mock.calls).toEqual([
      ['/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 }],
      ['/api/v1/auth/step-up', { ...exact, method: 'POST', body: { code: '123456' } }],
    ]);
  });
  it('does not consume a factor in the wrong session or account', async () => {
    mocks.token.mockResolvedValue(token(other));
    expect(await stepUpWithCode(user, binding, '123456')).toEqual({
      ok: false,
      code: 'STEP_UP_OWNER_STALE',
    });
    expect(mocks.api).not.toHaveBeenCalled();
    mocks.token.mockResolvedValue(token());
    mocks.api.mockResolvedValueOnce({ ...own, userId: other });
    expect(await stepUpWithCode(user, binding, '123456')).toEqual({
      ok: false,
      code: 'STEP_UP_OWNER_STALE',
    });
    expect(mocks.api).toHaveBeenCalledTimes(1);
  });
  it.each([
    undefined,
    {},
    { steppedUpAt: '2026-02-30T12:00:00Z', validForSeconds: 900 },
    { steppedUpAt: '2000-01-01T00:00:00Z', validForSeconds: 900 },
    { steppedUpAt: '2099-01-01T00:00:00Z', validForSeconds: 900 },
  ])('does not acknowledge malformed or stale proofs', async (bad) => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await stepUpWithCode(user, binding, '123456')).toEqual({
      ok: false,
      code: 'STEP_UP_PROOF_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
  it('keeps explicit invalid-code refusal distinct from an unknown response; no automatic replay', async () => {
    mocks.api
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(
        new ApiError(401, { error: { code: 'OTP_INVALID', message: 'Code did not match.' } }, ''),
      );
    expect(await stepUpWithCode(user, binding, '123456')).toMatchObject({
      ok: false,
      code: 'OTP_INVALID',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
    mocks.api
      .mockReset()
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(new Error('transport lost'));
    expect(await stepUpWithCode(user, binding, '123456')).toEqual({
      ok: false,
      code: 'STEP_UP_PROOF_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
});
describe('passkey step-up ceremony', () => {
  it('checks exact options and response challenge before acknowledging the fresh proof', async () => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(options);
    expect(await beginPasskeyStepUp(user, binding)).toMatchObject({ ok: true, options });
    expect(mocks.api).toHaveBeenNthCalledWith(2, '/api/v1/auth/webauthn/step-up/options', {
      ...exact,
      method: 'POST',
      boundedJsonBytes: 65536,
    });
    mocks.api.mockReset().mockResolvedValueOnce(own).mockResolvedValueOnce(fresh());
    expect(await finishPasskeyStepUp(user, binding, challenge, response())).toMatchObject({
      ok: true,
      proof: { validForSeconds: 900 },
    });
    expect(mocks.api).toHaveBeenNthCalledWith(2, '/api/v1/auth/webauthn/step-up', {
      ...exact,
      method: 'POST',
      body: { response: response() },
    });
  });
  it('refuses malformed options and a different ceremony', async () => {
    for (const bad of [
      { ...options, allowCredentials: [] },
      { ...options, challenge: 'bad' },
      { ...options, rpId: 'https://invalid.test' },
    ]) {
      mocks.api.mockReset().mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
      expect(await beginPasskeyStepUp(user, binding)).toEqual({
        ok: false,
        code: 'STEP_UP_OPTIONS_UNCONFIRMED',
      });
    }
    mocks.api.mockReset();
    expect(
      await finishPasskeyStepUp(
        user,
        binding,
        challenge,
        response(Buffer.alloc(32, 4).toString('base64url')),
      ),
    ).toEqual({ ok: false, code: 'STEP_UP_INVALID_INPUT' });
    expect(mocks.api).not.toHaveBeenCalled();
  });
  it('validates duration and challenge metadata without retaining credentials', () => {
    const now = Date.now(),
      at = new Date(now).toISOString();
    expect(readStepUpProof({ steppedUpAt: at, validForSeconds: 0 }, now, now)).toBeNull();
    expect(readStepUpProof({ steppedUpAt: at, validForSeconds: 900 }, now, now)).toEqual({
      steppedUpAt: at,
      validForSeconds: 900,
    });
    expect(readStepUpOptions(options)).not.toBeNull();
    expect(matchesStepUpChallenge(response(), challenge)).toBe(true);
  });
});
