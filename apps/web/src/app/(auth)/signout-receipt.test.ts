import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  access: vi.fn(),
  refresh: vi.fn(),
  clear: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', async (original) => ({
  ...(await original<typeof import('@/lib/session')>()),
  getAccessToken: mocks.access,
  getRefreshToken: mocks.refresh,
  clearSession: mocks.clear,
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
import { ApiError } from '@/lib/api';
import { signOut } from './actions';
const redirect = new Error('synthetic redirect');
const exact = { method: 'POST', expectedStatus: 204, rejectRedirect: true };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.redirect.mockImplementation(() => {
    throw redirect;
  });
  mocks.access.mockResolvedValueOnce('synthetic-access').mockResolvedValue(undefined);
  mocks.refresh.mockResolvedValueOnce('synthetic-refresh').mockResolvedValue(undefined);
  mocks.clear.mockResolvedValue(true);
  mocks.api.mockResolvedValue(undefined);
});
it('preserves explicit pre-execution 401 refresh semantics, exact native204, then verifies both cookies absent', async () => {
  await expect(signOut()).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith('/api/v1/auth/logout', exact);
  expect(mocks.clear).toHaveBeenCalledTimes(1);
  expect(mocks.access).toHaveBeenCalledTimes(2);
  expect(mocks.refresh).toHaveBeenCalledTimes(2);
  expect(mocks.api.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.clear.mock.invocationCallOrder[0]!,
  );
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login');
});
it.each([200, 202, 503])(
  'unexpected HTTP %s cannot claim revocation; clears browser locally and reports remote uncertainty',
  async (status) => {
    mocks.api.mockRejectedValueOnce(new ApiError(status, undefined, 'synthetic unconfirmed'));
    await expect(signOut()).rejects.toBe(redirect);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login?logout=remote');
  },
);
it('transport uncertainty never repeats remote logout and still verifies local clearance', async () => {
  mocks.api.mockRejectedValueOnce(new Error('synthetic lost response'));
  await expect(signOut()).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(mocks.clear).toHaveBeenCalledTimes(1);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login?logout=remote');
});
it('remaining refresh or unreadable local cookies never claim browser signout', async () => {
  mocks.refresh
    .mockReset()
    .mockResolvedValueOnce('synthetic-refresh')
    .mockResolvedValueOnce('synthetic-refresh');
  await expect(signOut()).rejects.toBe(redirect);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login?logout=local');
});
it('both failures produce read-only review instead of false sign-out success or repeated mutation', async () => {
  mocks.api.mockRejectedValueOnce(new Error('synthetic network failure'));
  mocks.clear.mockRejectedValueOnce(new Error('synthetic cookie failure'));
  mocks.refresh
    .mockReset()
    .mockResolvedValueOnce('synthetic-refresh')
    .mockRejectedValueOnce(new Error('synthetic read failure'));
  await expect(signOut()).rejects.toBe(redirect);
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(mocks.clear).toHaveBeenCalledTimes(1);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login?logout=both');
});
it('refresh-only browser follows existing no access-token policy, clears safely and does not claim remote revoke', async () => {
  mocks.access.mockReset().mockResolvedValue(undefined);
  await expect(signOut()).rejects.toBe(redirect);
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.clear).toHaveBeenCalledTimes(1);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login?logout=remote');
});
it('already-cleared browser does not dispatch a needless revocation', async () => {
  mocks.access.mockReset().mockResolvedValue(undefined);
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  await expect(signOut()).rejects.toBe(redirect);
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.clear).toHaveBeenCalledTimes(1);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/login');
});
