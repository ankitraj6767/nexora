import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), clearSession: vi.fn(), redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', async (original) => ({
  ...(await original<typeof import('@/lib/session')>()),
  clearSession: mocks.clearSession,
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: vi.fn(),
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
import { ApiError } from '@/lib/api';
import {
  requestPasswordReset,
  requestPhonePasswordReset,
  resetPassword,
  resetPasswordByPhone,
} from './actions';

const exact = { method: 'POST', anonymous: true, noRetry: true, rejectRedirect: true };
const email = 'fixture@example.invalid';
const phone = '+10000000000';
const password = 'synthetic-fixture-password';
const token = 'synthetic-reset-token';
const code = '000000';
function form(fields: Record<string, string>): FormData {
  const value = new FormData();
  Object.entries(fields).forEach(([key, field]) => value.set(key, field));
  return value;
}
const emailReset = () => form({ token, password, confirm: password });
const phoneReset = () => form({ phone, code, password, confirm: password });
const review = { code: 'RECOVERY_REVIEW' };
const redirect = new Error('synthetic redirect');
beforeEach(() => {
  vi.resetAllMocks();
  mocks.redirect.mockImplementation(() => {
    throw redirect;
  });
  mocks.clearSession.mockResolvedValue(true);
});

describe('anonymous recovery request receipt', () => {
  it('requires native empty 202 for email and phone, no redirect and no replay', async () => {
    mocks.api.mockResolvedValue(undefined);
    const first = await requestPasswordReset({}, form({ email }));
    const second = await requestPasswordReset({}, form({ email: 'different@example.invalid' }));
    expect(first).toEqual(second);
    expect(first.notice).toMatch(/if an account uses/i);
    expect(await requestPhonePasswordReset(phone)).toEqual({ ok: true, phone });
    expect(mocks.api).toHaveBeenNthCalledWith(1, '/api/v1/auth/password/forgot', {
      ...exact,
      expectedStatus: 202,
      body: { email },
    });
    expect(mocks.api).toHaveBeenNthCalledWith(3, '/api/v1/auth/password/forgot/phone', {
      ...exact,
      expectedStatus: 202,
      body: { phone },
    });
    expect(mocks.api).toHaveBeenCalledTimes(3);
    expect(mocks.clearSession).not.toHaveBeenCalled();
  });
  it.each([200, 204, 408, 503])(
    'retains uncertainty on HTTP %s and retires the email request',
    async (status) => {
      mocks.api.mockRejectedValue(new ApiError(status, undefined, 'synthetic unexpected receipt'));
      const result = await requestPasswordReset({}, form({ email }));
      expect(result).toMatchObject(review);
      expect(result.notice).toBeUndefined();
      expect(await requestPasswordReset(result, form({ email }))).toEqual(result);
      expect(mocks.api).toHaveBeenCalledTimes(1);
      expect(await requestPhonePasswordReset(phone)).toMatchObject({ ok: false, ...review });
      expect(mocks.api).toHaveBeenCalledTimes(2);
      expect(mocks.clearSession).not.toHaveBeenCalled();
    },
  );
  it('rejects nonempty 202 and transport uncertainty without account-specific success', async () => {
    mocks.api
      .mockResolvedValueOnce({ unexpected: true })
      .mockRejectedValueOnce(new Error('lost response'));
    expect(await requestPasswordReset({}, form({ email }))).toMatchObject(review);
    const result = await requestPhonePasswordReset(phone);
    expect(result).toMatchObject({ ok: false, ...review });
    expect(result.phone).toBeUndefined();
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
  it('preserves an explicit native rate-limit refusal without claiming a queued message', async () => {
    mocks.api.mockRejectedValue(
      new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'Wait' } }, ''),
    );
    expect(await requestPasswordReset({}, form({ email }))).toEqual({
      code: 'RATE_LIMITED',
      error: 'Wait',
    });
    expect(await requestPhonePasswordReset(phone)).toEqual({
      ok: false,
      code: 'RATE_LIMITED',
      error: 'Wait',
    });
  });
});

describe('anonymous password reset completion', () => {
  it('only exact native 204 leads to clearing local session and confirmed sign-in', async () => {
    mocks.api.mockResolvedValue(undefined);
    await expect(resetPassword({}, emailReset())).rejects.toBe(redirect);
    await expect(resetPasswordByPhone({}, phoneReset())).rejects.toBe(redirect);
    expect(mocks.api).toHaveBeenNthCalledWith(1, '/api/v1/auth/password/reset', {
      ...exact,
      expectedStatus: 204,
      body: { token, newPassword: password },
    });
    expect(mocks.api).toHaveBeenNthCalledWith(2, '/api/v1/auth/password/reset/phone', {
      ...exact,
      expectedStatus: 204,
      body: { phone, code, newPassword: password },
    });
    expect(mocks.clearSession).toHaveBeenCalledTimes(2);
    expect(mocks.redirect).toHaveBeenCalledTimes(2);
    expect(mocks.redirect).toHaveBeenCalledWith('/login?reset=1');
  });
  it.each([200, 202, 408, 503])(
    'HTTP %s never clears session, redirects or resends a consumed credential',
    async (status) => {
      mocks.api.mockRejectedValue(new ApiError(status, undefined, 'synthetic unexpected receipt'));
      const first = await resetPassword({}, emailReset());
      const second = await resetPasswordByPhone({}, phoneReset());
      expect(first).toMatchObject(review);
      expect(second).toMatchObject(review);
      expect(await resetPassword(first, emailReset())).toEqual(first);
      expect(await resetPasswordByPhone(second, phoneReset())).toEqual(second);
      expect(mocks.api).toHaveBeenCalledTimes(2);
      expect(mocks.clearSession).not.toHaveBeenCalled();
      expect(mocks.redirect).not.toHaveBeenCalled();
    },
  );
  it('preserves the native explicit rejection and allows correction rather than announcing success', async () => {
    mocks.api.mockRejectedValue(
      new ApiError(
        400,
        { error: { code: 'VALIDATION_FAILED', message: 'Try a different password' } },
        '',
      ),
    );
    expect(await resetPassword({}, emailReset())).toEqual({
      code: 'VALIDATION_FAILED',
      error: 'Try a different password',
    });
    expect(await resetPasswordByPhone({}, phoneReset())).toEqual({
      code: 'VALIDATION_FAILED',
      error: 'Try a different password',
    });
    expect(mocks.clearSession).not.toHaveBeenCalled();
  });
  it('preserves an already committed password change if local session clearing fails, and never repeats it', async () => {
    mocks.api.mockResolvedValue(undefined);
    mocks.clearSession
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('synthetic cookie failure'));
    const first = await resetPassword({}, emailReset());
    const second = await resetPasswordByPhone({}, phoneReset());
    expect(first).toMatchObject(review);
    expect(first.notice).toMatch(/password was changed/i);
    expect(second).toEqual(first);
    expect(await resetPassword(first, emailReset())).toEqual(first);
    expect(await resetPasswordByPhone(second, phoneReset())).toEqual(second);
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
