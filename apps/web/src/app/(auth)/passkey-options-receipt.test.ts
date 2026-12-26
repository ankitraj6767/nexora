import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), readMfa: vi.fn(), clearMfa: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/mfa-challenge', () => ({
  readMfaChallenge: mocks.readMfa,
  clearMfaChallenge: mocks.clearMfa,
  setMfaChallenge: vi.fn(),
}));
import { ApiError, api } from '@/lib/api';
import { beginPasskeySignIn } from './actions';
import { beginPasskeyLogin } from './passkey-login-actions';
const exact = {
  method: 'POST',
  anonymous: true,
  expectedStatus: 200,
  noRetry: true,
  rejectRedirect: true,
};
const native = {
  challenge: 'A'.repeat(43),
  rpId: 'localhost',
  timeoutMs: 60_000,
  allowCredentials: [],
  userVerification: 'required',
};
const mfa = {
  ...native,
  allowCredentials: [{ id: 'AA', transports: ['internal'] }],
  userVerification: 'preferred',
};
function whole(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.readMfa.mockResolvedValue({ ticket: 'synthetic-mfa', methods: ['webauthn'] });
});
it('standalone passkey only returns exact native200 discoverable options with mandatory UV', async () => {
  mocks.api.mockImplementationOnce(whole(native));
  expect(await beginPasskeyLogin()).toEqual({ ok: true, options: native });
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/webauthn/login/options',
    expect.objectContaining(exact),
  );
});
it('standalone passkey cannot return MFA-allowlist, preferred UV, non-JSON or wrong-status options', async () => {
  mocks.api
    .mockImplementationOnce(whole(mfa))
    .mockImplementationOnce(whole({ ...native, userVerification: 'preferred' }))
    .mockImplementationOnce(whole(native, new Headers({ 'content-type': 'text/html' })))
    .mockRejectedValueOnce(new ApiError(202, undefined, 'synthetic wrong status'));
  for (let i = 0; i < 4; i++) {
    const result = await beginPasskeyLogin();
    expect(result.ok).toBe(false);
    expect('options' in result).toBe(false);
  }
  expect(mocks.api).toHaveBeenCalledTimes(4);
});
it('pending MFA passkey uses only the server-side offered factor ticket and preserves native configured UV/allow-list', async () => {
  mocks.api.mockImplementationOnce(whole(mfa));
  expect(await beginPasskeySignIn()).toEqual({ ok: true, options: mfa });
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/webauthn/assertion/options',
    expect.objectContaining({ ...exact, body: { mfaTicket: 'synthetic-mfa' } }),
  );
  expect(mocks.clearMfa).not.toHaveBeenCalled();
});
it('MFA never invokes ceremony for missing or non-offered factor and does not discard another valid factor', async () => {
  mocks.readMfa.mockResolvedValueOnce({ ticket: 'synthetic-mfa', methods: ['totp'] });
  expect((await beginPasskeySignIn()).ok).toBe(false);
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.clearMfa).not.toHaveBeenCalled();
  mocks.readMfa.mockResolvedValueOnce(null);
  expect(await beginPasskeySignIn()).toMatchObject({ ok: false, code: 'MFA_TICKET_EXPIRED' });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.clearMfa).toHaveBeenCalledTimes(1);
});
it('malformed MFA options do not open a ceremony; known revoked ticket is cleared without replay', async () => {
  mocks.api
    .mockImplementationOnce(whole(native))
    .mockRejectedValueOnce(
      new ApiError(401, { error: { code: 'SESSION_REVOKED', message: 'Ticket gone' } }, ''),
    );
  const malformed = await beginPasskeySignIn();
  expect(malformed.ok).toBe(false);
  expect('options' in malformed).toBe(false);
  expect(mocks.clearMfa).not.toHaveBeenCalled();
  expect(await beginPasskeySignIn()).toMatchObject({ ok: false, code: 'MFA_TICKET_EXPIRED' });
  expect(mocks.clearMfa).toHaveBeenCalledTimes(1);
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
