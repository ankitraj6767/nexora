import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ access: vi.fn(), refresh: vi.fn() }));
vi.mock('./session', () => ({ getAccessToken: mocks.access, getRefreshToken: mocks.refresh }));
import { localLogoutVerified, logoutPath, parseLogoutReview } from './logout-status';
beforeEach(() => vi.resetAllMocks());
it('makes the truthful local/remote outcome explicit without credentials or arbitrary redirect', () => {
  expect(logoutPath(true, true)).toBe('/login');
  expect(logoutPath(false, true)).toBe('/login?logout=remote');
  expect(logoutPath(true, false)).toBe('/login?logout=local');
  expect(logoutPath(false, false)).toBe('/login?logout=both');
  expect(parseLogoutReview('remote')).toBe('remote');
  expect(parseLogoutReview('local')).toBe('local');
  expect(parseLogoutReview('both')).toBe('both');
  expect(parseLogoutReview('https://untrusted.invalid')).toBeNull();
  expect(parseLogoutReview(['remote'])).toBeNull();
});
it('requires readback of both cookie absences and never treats read failure as sign-out', async () => {
  mocks.access.mockResolvedValue(undefined);
  mocks.refresh.mockResolvedValue(undefined);
  expect(await localLogoutVerified()).toBe(true);
  mocks.refresh.mockResolvedValueOnce('synthetic-refresh');
  expect(await localLogoutVerified()).toBe(false);
  mocks.access.mockResolvedValueOnce('synthetic-access');
  expect(await localLogoutVerified()).toBe(false);
  mocks.refresh.mockRejectedValueOnce(new Error('synthetic read failure'));
  expect(await localLogoutVerified()).toBe(false);
});
