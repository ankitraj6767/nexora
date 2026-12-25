import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), token: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { requestExport, downloadExport } from './account-actions';
import { passkeyBinding } from '../security/passkey-session';
const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const request = '0195cbb9-ec7a-7501-b234-2ed90fd4c213';
const token = (session = sid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: user, sid: session })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const own = { isSelf: true, userId: user };
const receipt = () => ({
  requestId: request,
  part: 1,
  partCount: 2,
  url: 'https://exports.fixture.invalid/part1.zip?synthetic=1',
  urlExpiresAt: new Date(Date.now() + 600000).toISOString(),
  archiveExpiresAt: new Date(Date.now() + 86400000).toISOString(),
  partBytes: 100,
  manifestSha256: 'A'.repeat(64),
});
const json =
  (value: unknown) => (_path: string, options: { onHeaders: (headers: Headers) => void }) => {
    options.onHeaders(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve(value);
  };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
  vi.stubEnv('NEXORA_EXPORT_DOWNLOAD_ORIGIN', 'https://exports.fixture.invalid');
});
afterEach(() => vi.unstubAllEnvs());
it('does not dispatch request or capability from a replaced owner session', async () => {
  mocks.token.mockResolvedValue(token(other));
  expect(await requestExport(user, binding)).toEqual({ ok: false, unconfirmed: true });
  expect(await downloadExport(user, binding, request, 'fixture-password', 1, 2)).toMatchObject({
    ok: false,
  });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.revalidate).not.toHaveBeenCalled();
});
it('one exact accepted request after authenticated own-read, no automatic repeat', async () => {
  mocks.api
    .mockResolvedValueOnce(own)
    .mockImplementationOnce(json({ requestId: request, created: true, status: 'RECEIVED' }));
  expect(await requestExport(user, binding)).toEqual({ ok: true, alreadyQueued: false });
  expect(mocks.api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/users/me/export',
    expect.objectContaining({
      expectedStatus: 202,
      noRetry: true,
      rejectRedirect: true,
      method: 'POST',
    }),
  );
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
it.each(['wrong-count', 'overlong-expiry', 'wrong-origin', 'partial', 'replacement'] as const)(
  'withholds synthetic URL for %s',
  async (kind) => {
    const response = receipt();
    if (kind === 'wrong-count') response.partCount = 3;
    if (kind === 'overlong-expiry')
      response.urlExpiresAt = new Date(Date.now() + 86400000).toISOString();
    if (kind === 'wrong-origin') response.url = 'https://other.fixture.invalid/x';
    mocks.api
      .mockResolvedValueOnce(own)
      .mockImplementationOnce(
        (_path: string, options: { onHeaders: (headers: Headers) => void }) => {
          if (kind === 'replacement') mocks.token.mockResolvedValue(token(other));
          options.onHeaders(
            new Headers(
              kind === 'partial'
                ? { 'content-type': 'application/json', 'content-range': 'bytes 0-5/100' }
                : { 'content-type': 'application/json' },
            ),
          );
          return Promise.resolve(response);
        },
      );
    expect(await downloadExport(user, binding, request, 'fixture-password', 1, 2)).toEqual({
      ok: false,
      error: 'We could not prepare your download.',
      code: 'EXPORT_DOWNLOAD_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  },
);
