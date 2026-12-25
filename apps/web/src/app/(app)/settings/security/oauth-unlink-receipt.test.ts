import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { disconnect } from './security-actions';
vi.mock('./step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(() => Promise.resolve({ ok: true })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const row = (provider: string) => ({
  provider: provider.toUpperCase(),
  linkedAt: '2026-12-25T00:00:00Z',
  email: null,
});
const previous = (provider: string) => JSON.stringify([provider, row(provider).linkedAt, null]);
const status = (provider: string) => ({
  providers: [provider.toUpperCase()],
  connected: [row(provider)],
  confirmWith: 'password',
  hasPassword: true,
});
beforeEach(() => vi.resetAllMocks());
it('confirms only the native empty 204 unlink without competing Flight invalidation or automatic replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(status('google'))
    .mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers());
      return Promise.resolve(undefined);
    });
  expect(
    await disconnect(
      'fixture-owner',
      'fixture-binding',
      'google',
      previous('google'),
      'fixture-password',
    ),
  ).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/auth/oauth/google/unlink', {
    method: 'POST',
    body: { currentPassword: 'fixture-password' },
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
    onHeaders: vi.mocked(api).mock.calls[1]?.[1]?.onHeaders,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([200, 202, 408, 503])('keeps an ambiguous HTTP %s unlink unconfirmed', async (status) => {
  vi.mocked(api)
    .mockResolvedValueOnce({
      providers: ['GOOGLE'],
      connected: [row('google')],
      confirmWith: 'password',
      hasPassword: true,
    })
    .mockRejectedValueOnce(new ApiError(status, undefined, 'Unconfirmed'));
  expect(
    await disconnect('fixture-owner', 'fixture-binding', 'google', previous('google'), undefined),
  ).toEqual({ ok: false, code: 'UNLINK_UNCONFIRMED' });
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('retains a real step-up challenge rather than treating it as a disconnected provider', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(status('apple'))
    .mockRejectedValueOnce(
      new ApiError(
        403,
        { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm your identity' } },
        '',
      ),
    );
  expect(
    await disconnect('fixture-owner', 'fixture-binding', 'apple', previous('apple'), undefined),
  ).toEqual({
    ok: false,
    code: 'STEP_UP_REQUIRED',
    error: 'Confirm your identity',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
