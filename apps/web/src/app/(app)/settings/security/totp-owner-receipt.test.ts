import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), token: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { beginTotp, confirmTotp, regenerateRecoveryCodes, removeTotp } from './security-actions';
import { passkeyBinding } from './passkey-session';
import { readTotpEnrolment } from './totp-receipt';

const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const token = (subject = user, session = sid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: subject, sid: session })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const handle = 'fixture_user';
const owner = { isSelf: true, userId: user, handle };
const seed = 'A'.repeat(32); // deterministic unusable test fixture, never a real account seed
const receipt = {
  issuer: 'Fixture Test',
  secret: seed,
  provisioningUri:
    'otpauth://totp/Fixture%20Test:%40fixture_user?secret=' +
    seed +
    '&issuer=Fixture%20Test&algorithm=SHA1&digits=6&period=30',
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
});
it('accepts only a correlated seed, explicit issuer, owner label and complete parameter receipt', () => {
  expect(readTotpEnrolment(receipt, handle)).toEqual(receipt);
});
it.each([
  { ...receipt, secret: 'B'.repeat(32) },
  { ...receipt, provisioningUri: receipt.provisioningUri.replace('fixture_user', 'somebody') },
  { ...receipt, provisioningUri: receipt.provisioningUri.replace('otpauth:', 'https:') },
  { ...receipt, provisioningUri: receipt.provisioningUri + '&secret=' + seed },
  { ...receipt, provisioningUri: receipt.provisioningUri.replace('digits=6', 'digits=8') },
  { ...receipt, provisioningUri: receipt.provisioningUri + '#other' },
  { ...receipt, issuer: 'Different' },
  {
    ...receipt,
    provisioningUri: receipt.provisioningUri.replace('algorithm=SHA1', 'algorithm=SHA256'),
  },
])('withholds an inconsistent seed receipt %#', (value) => {
  expect(readTotpEnrolment(value, handle)).toBeNull();
});
it('begins one exact owner-bound no-retry request', async () => {
  mocks.api
    .mockResolvedValueOnce(owner)
    .mockImplementationOnce((_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve(receipt);
    });
  expect(await beginTotp(user, binding)).toEqual({ ok: true, enrolment: receipt });
  expect(mocks.api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/auth/mfa/totp',
    expect.objectContaining({
      method: 'POST',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
it('withholds the seed if the response is partial and does not replay', async () => {
  mocks.api
    .mockResolvedValueOnce(owner)
    .mockImplementationOnce((_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(
        new Headers({ 'content-type': 'application/json', 'content-range': 'bytes 0-10/500' }),
      );
      return Promise.resolve(receipt);
    });
  expect(await beginTotp(user, binding)).toEqual({ ok: false, code: 'TOTP_BEGIN_UNCONFIRMED' });
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
const operations = [
  () => beginTotp(user, binding),
  () => confirmTotp(user, binding, '123456'),
  () => regenerateRecoveryCodes(user, binding),
  () => removeTotp(user, binding),
];
it.each(operations)(
  'does not dispatch a credential mutation from a replaced session %#',
  async (run) => {
    mocks.token.mockResolvedValue(token(user, other));
    expect(await run()).toMatchObject({ ok: false });
    expect(mocks.api).not.toHaveBeenCalled();
  },
);
it.each(operations)(
  'does not dispatch a credential mutation for mismatched own-read %#',
  async (run) => {
    mocks.api.mockResolvedValue({ ...owner, userId: other });
    expect(await run()).toMatchObject({ ok: false });
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  },
);
