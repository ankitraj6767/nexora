import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  token: vi.fn(),
  clear: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token, clearSession: mocks.clear }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { deactivateAccount, deleteAccount, cancelDeletion } from './account-actions';
import { passkeyBinding } from '../security/passkey-session';
const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const session = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const token = (sid = session) =>
  'fixture.' + Buffer.from(JSON.stringify({ sub: user, sid })).toString('base64url') + '.fixture';
const binding = passkeyBinding(token(), user)!;
const own = { userId: user, isSelf: true };
const request = '0195cbb9-ec7a-7501-b234-2ed90fd4c215';
const marker = createHash('sha256')
  .update('nexora.deletion.request.v1\0')
  .update(request)
  .digest('hex');
const none = { state: 'NONE' };
const open = (phase = 'VERIFIED') => ({
  state: 'OPEN',
  request: { requestId: request, phase, cancellable: phase !== 'IN_PROGRESS' },
});
const headers =
  (value: unknown) => (_path: string, options: { onHeaders: (headers: Headers) => void }) => {
    options.onHeaders(
      new Headers({ 'cache-control': 'private,no-store', 'content-type': 'application/json' }),
    );
    return Promise.resolve(value);
  };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
});
it('stale session cannot pause, schedule, or cancel and never clears cookies', async () => {
  mocks.token.mockResolvedValue(token(other));
  expect(await deactivateAccount(user, binding, '')).toMatchObject({ ok: false });
  expect(await deleteAccount(user, binding, 'fixture-password', '')).toMatchObject({ ok: false });
  expect(await cancelDeletion(user, binding, marker)).toMatchObject({ ok: false });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.clear).not.toHaveBeenCalled();
});
it.each([open(), open('IN_PROGRESS'), {}])(
  'does not offer a destructive mutation without exact no-open-deletion authority %#',
  async (status) => {
    mocks.api.mockResolvedValueOnce(own).mockImplementationOnce(headers(status));
    expect(await deactivateAccount(user, binding, '')).toEqual({
      ok: false,
      code: 'LIFECYCLE_STATE_CHANGED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(mocks.clear).not.toHaveBeenCalled();
  },
);
it.each([none, open('IN_PROGRESS')])(
  'does not cancel a missing or irreversible current deletion %#',
  async (status) => {
    mocks.api.mockResolvedValueOnce(own).mockImplementationOnce(headers(status));
    expect(await cancelDeletion(user, binding, marker)).toEqual({ ok: false, unconfirmed: true });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  },
);
it('withholds cancellation for a replaced current request marker', async () => {
  mocks.api.mockResolvedValueOnce(own).mockImplementationOnce(headers(open()));
  expect(await cancelDeletion(user, binding, 'different')).toEqual({
    ok: false,
    unconfirmed: true,
  });
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
it('cancels only the currently verified marker with exact 204 and no retry', async () => {
  mocks.api
    .mockResolvedValueOnce(own)
    .mockImplementationOnce(headers(open()))
    .mockImplementationOnce(headers(undefined));
  expect(await cancelDeletion(user, binding, marker)).toEqual({ ok: true });
  expect(mocks.api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/users/me/deletion',
    expect.objectContaining({
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  expect(mocks.clear).not.toHaveBeenCalled();
  expect(mocks.revalidate).toHaveBeenCalledOnce();
});
it('confirmed pause clears only original session and does not navigate from changed owner', async () => {
  mocks.api
    .mockResolvedValueOnce(own)
    .mockImplementationOnce(headers(none))
    .mockImplementationOnce((_path, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(new Headers({ 'content-type': 'application/json' }));
      mocks.token.mockResolvedValue(token(other));
      return Promise.resolve({ signedOutEverywhere: true, sessionsEnded: 1 });
    });
  expect(await deactivateAccount(user, binding, '')).toMatchObject({
    ok: false,
    code: 'LIFECYCLE_UNCONFIRMED',
  });
  expect(mocks.api).toHaveBeenCalledTimes(3);
  expect(mocks.clear).not.toHaveBeenCalled();
});
