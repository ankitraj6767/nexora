import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { sameStaffStepUpScope } from '@/lib/staff-step-up-scope';
import {
  stepUpWithCode,
  verifyStaffStepUpScope,
  readStaffStepUpMethods,
  beginStaffPasskeyStepUp,
  finishStaffPasskeyStepUp,
} from './step-up-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/staff-step-up-scope', () => ({ sameStaffStepUpScope: vi.fn() }));
const scope = { userId: '00000000-0000-4000-8000-000000000001', binding: 'a'.repeat(64) };
const profile = { userId: scope.userId };
const status = {
  totpEnrolled: true,
  recoveryCodesRemaining: 2,
  webauthnCredentials: 1,
  webauthnAvailable: true,
};
const options = {
  challenge: 'A'.repeat(43),
  rpId: 'localhost',
  timeoutMs: 120_000,
  allowCredentials: [{ id: 'AQID', transports: ['internal'] }],
  userVerification: 'required',
};
const proof = () => ({ steppedUpAt: new Date().toISOString(), validForSeconds: 900 });
const exact = { expectedStatus: 200, noRetry: true };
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
});
it('only exact native200 recent factor receipt for the current staff session confirms code', async () => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(proof());
  expect((await stepUpWithCode('000 000', scope)).success).toBe('Confirmed.');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', exact);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/auth/step-up', {
    ...exact,
    method: 'POST',
    body: { code: '000000' },
  });
});
it.each([
  null,
  {},
  { steppedUpAt: 'invalid', validForSeconds: 900 },
  { steppedUpAt: '2020-12-25T12:00:00Z', validForSeconds: 900 },
  { steppedUpAt: new Date().toISOString(), validForSeconds: 0 },
  { steppedUpAt: new Date().toISOString(), validForSeconds: '900' },
  { steppedUpAt: new Date().toISOString(), validForSeconds: 1.5 },
])('malformed or stale factor response never confirms (%j)', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(raw);
  const result = await stepUpWithCode('000000', scope);
  expect(result.actionUnconfirmed).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  new Error('transport'),
  new ApiError(503, { error: { code: 'FORBIDDEN', message: 'Synthetic response' } }, 'fixture'),
])('factor transport uncertainty never confirms (%s)', async (error) => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockRejectedValueOnce(error);
  const result = await stepUpWithCode('000000', scope);
  expect(result.actionUnconfirmed).toBe(true);
  expect(result.success).toBeUndefined();
});
it('native rejected factor remains explicit error without claiming a confirmed factor', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CODE', message: 'Code refused' } }, 'fixture'),
    );
  const result = await stepUpWithCode('000000', scope);
  expect(result.error).toBeDefined();
  expect(result.success).toBeUndefined();
  expect(result.actionUnconfirmed).toBeUndefined();
});
it('stale session marker blocks either factor before any API request', async () => {
  vi.mocked(sameStaffStepUpScope).mockResolvedValue(false);
  expect((await stepUpWithCode('000000', scope)).actionUnconfirmed).toBe(true);
  expect((await beginStaffPasskeyStepUp(scope)).actionUnconfirmed).toBe(true);
  expect(
    (await finishStaffPasskeyStepUp(scope, options.challenge, assertion())).actionUnconfirmed,
  ).toBe(true);
  expect(api).not.toHaveBeenCalled();
});
it('different current profile owner never confirms the stale view', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: '00000000-0000-4000-8000-000000000002' });
  expect((await verifyStaffStepUpScope(scope)).actionUnconfirmed).toBe(true);
  expect(api).toHaveBeenCalledOnce();
});
it('session changes during valid factor receipt never authorize replay', async () => {
  vi.mocked(sameStaffStepUpScope)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(proof());
  const result = await stepUpWithCode('000000', scope);
  expect(result.actionUnconfirmed).toBe(true);
  expect(result.success).toBeUndefined();
});
it('factor choices come from current authoritative enrollment/capability only', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...status, totpEnrolled: false, recoveryCodesRemaining: 0 });
  expect(await readStaffStepUpMethods(scope)).toMatchObject({
    methods: { code: false, passkey: true },
  });
});
it('passkey begin uses exact current enrolled factor and required-UV options', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce(options);
  expect(await beginStaffPasskeyStepUp(scope)).toEqual({
    success: 'Passkey options confirmed.',
    options,
  });
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/auth/webauthn/step-up/options', {
    ...exact,
    method: 'POST',
  });
});
it('disabled passkeys or weaker options cannot begin an assertion', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...status, webauthnAvailable: false });
  expect((await beginStaffPasskeyStepUp(scope)).options).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api).mockClear();
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...options, userVerification: 'preferred' });
  expect((await beginStaffPasskeyStepUp(scope)).actionUnconfirmed).toBe(true);
});
it('passkey finish preserves exact current scope, original public challenge and native current proof', async () => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(proof());
  expect(await finishStaffPasskeyStepUp(scope, options.challenge, assertion())).toEqual({
    success: 'Confirmed.',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/auth/webauthn/step-up', {
    ...exact,
    method: 'POST',
    body: { response: assertion() },
  });
});
it('wrong public challenge or malformed assertion never calls a factor endpoint', async () => {
  expect(
    (await finishStaffPasskeyStepUp(scope, options.challenge, assertion('B'.repeat(43)))).error,
  ).toContain('did not match');
  expect((await finishStaffPasskeyStepUp(scope, options.challenge, 'not json')).error).toContain(
    'did not match',
  );
  expect(api).not.toHaveBeenCalled();
});
