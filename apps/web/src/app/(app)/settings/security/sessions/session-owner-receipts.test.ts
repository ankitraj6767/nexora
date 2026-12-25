import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  token: vi.fn(),
  clear: vi.fn(),
  redirect: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token, clearSession: mocks.clear }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
import { revokeSession, revokeOtherSessions, signOutHere } from '../security-actions';
import { sessionBindingForId } from '../passkey-session';
import { readSessionViews, readSigninViews } from './session-receipts';
const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const current = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const different = '0195cbb9-ec7a-7501-b234-2ed90fd4c213';
const token = (sid = current) =>
  'fixture.' + Buffer.from(JSON.stringify({ sub: user, sid })).toString('base64url') + '.fixture';
const binding = sessionBindingForId(user, current)!;
const owner = { isSelf: true, userId: user };
const row = (sessionId: string, current: boolean) => ({
  sessionId,
  current,
  createdAt: '2026-12-26T00:00:00Z',
  authMethods: ['password'],
});
const list = [row(current, true), row(other, false)];
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
  mocks.redirect.mockImplementation(() => {
    throw Error('fixture redirect');
  });
});
it('does not treat malformed and duplicate current rows as authoritative sessions', () => {
  expect(readSessionViews(list)).toEqual(list);
  expect(readSessionViews([row(current, false)])).toBeNull();
  expect(readSessionViews([row(current, true), row(other, true)])).toBeNull();
  expect(readSessionViews([row(current, true), row(current, false)])).toBeNull();
  expect(
    readSigninViews([
      { at: 'not-a-date', outcome: 'SUCCESS', newDevice: true, currentSession: true },
    ]),
  ).toBeNull();
  expect(readSigninViews([])).toEqual([]);
});
it('does not mutate from a replaced owner session or clear the replacement cookie', async () => {
  mocks.token.mockResolvedValue(token(different));
  expect(await revokeSession(user, binding, other)).toMatchObject({ ok: false });
  expect(await revokeOtherSessions(user, binding)).toMatchObject({ ok: false });
  await expect(signOutHere(user, binding)).rejects.toThrow('fixture redirect');
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.clear).not.toHaveBeenCalled();
  expect(mocks.redirect).toHaveBeenCalledWith('/settings/security/sessions');
});
it.each([current, different])(
  'does not revoke a selected current or absent session %#',
  async (id) => {
    mocks.api.mockResolvedValueOnce(owner).mockResolvedValueOnce(list);
    expect(await revokeSession(user, binding, id)).toEqual({
      ok: false,
      code: 'SESSION_SELECTION_STALE',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  },
);
it('notices mismatch between authenticated current session and current response row', async () => {
  mocks.api
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce([row(different, true), row(other, false)]);
  expect(await revokeOtherSessions(user, binding)).toEqual({
    ok: false,
    code: 'SESSION_SELECTION_STALE',
  });
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
it('one exact DELETE on own noncurrent selected session', async () => {
  mocks.api
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(list)
    .mockImplementationOnce((_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(new Headers());
      return Promise.resolve(undefined);
    });
  expect(await revokeSession(user, binding, other)).toEqual({ ok: true });
  expect(mocks.api).toHaveBeenNthCalledWith(
    3,
    `/api/v1/auth/sessions/${other}`,
    expect.objectContaining({
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  expect(mocks.api).toHaveBeenCalledTimes(3);
});
it('explicit local sign-out still clears the selected session cookies after a synthetic transport interruption', async () => {
  mocks.api.mockRejectedValueOnce(new Error('fixture unavailable'));
  await expect(signOutHere(user, binding)).rejects.toThrow('fixture redirect');
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/logout',
    expect.objectContaining({ noRetry: true, expectedStatus: 204, rejectRedirect: true }),
  );
  expect(mocks.clear).toHaveBeenCalledOnce();
  expect(mocks.redirect).toHaveBeenCalledWith('/login');
});
