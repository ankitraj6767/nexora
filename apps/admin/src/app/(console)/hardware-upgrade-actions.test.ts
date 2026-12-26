import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError, refreshHardwareSession } from '@/lib/api';
import { sameStaffStepUpScope } from '@/lib/staff-step-up-scope';
import { beginHardwareUpgrade, finishHardwareUpgrade } from './hardware-upgrade-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
  refreshHardwareSession: vi.fn(),
}));
vi.mock('@/lib/staff-step-up-scope', () => ({ sameStaffStepUpScope: vi.fn() }));
const scope = { userId: '00000000-0000-4000-8000-000000000001', binding: 'a'.repeat(64) };
const enrolled = { webauthnAvailable: true, webauthnCredentials: 1 };
const options = {
  challenge: 'A'.repeat(43),
  rpId: 'localhost',
  timeoutMs: 120_000,
  allowCredentials: [{ id: 'AQID', transports: ['internal'] }],
  userVerification: 'required',
};
const exact = { expectedStatus: 200, noRetry: true };
const proof = () => ({ steppedUpAt: new Date().toISOString(), validForSeconds: 900 });
const assertion = (challenge = options.challenge) =>
  JSON.stringify({
    response: {
      clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge })).toString(
        'base64url',
      ),
    },
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(sameStaffStepUpScope).mockResolvedValue(true);
  vi.mocked(refreshHardwareSession).mockResolvedValue(true);
});
it('uses only authenticated carve-out MFA status before native options, not bypassing ordinary profile gate', async () => {
  vi.mocked(api).mockResolvedValueOnce(enrolled).mockResolvedValueOnce(options);
  expect(await beginHardwareUpgrade(scope)).toEqual({
    success: 'Passkey options confirmed.',
    options,
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/auth/mfa', exact);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/auth/webauthn/step-up/options', {
    ...exact,
    method: 'POST',
  });
});
it.each([
  { webauthnAvailable: false, webauthnCredentials: 1 },
  { webauthnAvailable: true, webauthnCredentials: 0 },
  { webauthnAvailable: true, webauthnCredentials: '1' },
])('no configured/registered passkey prevents ceremony (%j)', async (status) => {
  vi.mocked(api).mockResolvedValueOnce(status);
  const result = await beginHardwareUpgrade(scope);
  expect(result.options).toBeUndefined();
  expect(result.error).toContain('No enrolled passkey');
  expect(api).toHaveBeenCalledOnce();
});
it('weaker requested user verification never starts upgrade', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(enrolled)
    .mockResolvedValueOnce({ ...options, userVerification: 'preferred' });
  expect((await beginHardwareUpgrade(scope)).actionUnconfirmed).toBe(true);
});
it('upgrade succeeds only after native current proof AND ordinary profile gate accepts same owner', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(enrolled)
    .mockResolvedValueOnce(proof())
    .mockResolvedValueOnce({ userId: scope.userId });
  expect(await finishHardwareUpgrade(scope, options.challenge, assertion())).toEqual({
    success: 'Hardware factor confirmed for this staff session.',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/auth/webauthn/step-up', {
    ...exact,
    method: 'POST',
    body: { response: assertion() },
  });
  expect(refreshHardwareSession).toHaveBeenCalledExactlyOnceWith(scope);
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/users/me', exact);
  expect(vi.mocked(refreshHardwareSession).mock.invocationCallOrder[0]).toBeGreaterThan(
    vi.mocked(api).mock.invocationCallOrder[1] ?? Infinity,
  );
});
it('accepted assertion with still-refused profile gate never falsely claims access', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(enrolled)
    .mockResolvedValueOnce(proof())
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'MFA_REQUIRED', message: 'Denied' } }, 'Denied'),
    );
  const result = await finishHardwareUpgrade(scope, options.challenge, assertion());
  expect(result.actionUnconfirmed).toBe(true);
  expect(result.success).toBeUndefined();
  expect(result.error).toContain('access is not yet confirmed');
});
it('different returned owner or malformed proof never reports hardware access', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(enrolled)
    .mockResolvedValueOnce(proof())
    .mockResolvedValueOnce({ userId: '00000000-0000-4000-8000-000000000002' });
  expect(
    (await finishHardwareUpgrade(scope, options.challenge, assertion())).actionUnconfirmed,
  ).toBe(true);
  vi.mocked(api).mockClear();
  vi.mocked(api)
    .mockResolvedValueOnce(enrolled)
    .mockResolvedValueOnce({ steppedUpAt: 'invalid', validForSeconds: 900 });
  expect(
    (await finishHardwareUpgrade(scope, options.challenge, assertion())).actionUnconfirmed,
  ).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('stale marker and mismatched browser challenge both prevent factor submission', async () => {
  vi.mocked(sameStaffStepUpScope).mockResolvedValue(false);
  expect((await beginHardwareUpgrade(scope)).actionUnconfirmed).toBe(true);
  expect(
    (await finishHardwareUpgrade(scope, options.challenge, assertion('B'.repeat(43)))).error,
  ).toContain('did not match');
  expect(
    (await finishHardwareUpgrade(scope, options.challenge, assertion())).actionUnconfirmed,
  ).toBe(true);
  expect(api).not.toHaveBeenCalled();
});
it('session changed after exact proof never reuses it to gain console access', async () => {
  vi.mocked(sameStaffStepUpScope)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  vi.mocked(api).mockResolvedValueOnce(enrolled).mockResolvedValueOnce(proof());
  expect(
    (await finishHardwareUpgrade(scope, options.challenge, assertion())).actionUnconfirmed,
  ).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});

it('confirmed hardware proof with unconfirmed rotation never reads or claims privileged access or repeats proof', async () => {
  vi.mocked(api).mockResolvedValueOnce(enrolled).mockResolvedValueOnce(proof());
  vi.mocked(refreshHardwareSession).mockResolvedValue(false);
  const result = await finishHardwareUpgrade(scope, options.challenge, assertion());
  expect(result.actionUnconfirmed).toBe(true);
  expect(result.error).toContain('refresh could not be confirmed');
  expect(result.success).toBeUndefined();
  expect(refreshHardwareSession).toHaveBeenCalledExactlyOnceWith(scope);
  expect(api).toHaveBeenCalledTimes(2);
});
