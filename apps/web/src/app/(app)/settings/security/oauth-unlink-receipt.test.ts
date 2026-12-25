import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { disconnect } from './security-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
it('confirms only the native empty 204 unlink without competing Flight invalidation or automatic replay', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await disconnect('google', 'fixture-password')).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/auth/oauth/google/unlink', {
    method: 'POST',
    body: { currentPassword: 'fixture-password' },
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([200, 202, 408, 503])('keeps an ambiguous HTTP %s unlink unconfirmed', async (status) => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Unconfirmed'));
  expect(await disconnect('google', undefined)).toEqual({ ok: false, code: 'UNLINK_UNCONFIRMED' });
  expect(api).toHaveBeenCalledTimes(1);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('retains a real step-up challenge rather than treating it as a disconnected provider', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      403,
      { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm your identity' } },
      '',
    ),
  );
  expect(await disconnect('apple', undefined)).toEqual({
    ok: false,
    code: 'STEP_UP_REQUIRED',
    error: 'Confirm your identity',
  });
  expect(api).toHaveBeenCalledTimes(1);
});
