import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { clearSession } from '@/lib/session';
import { cancelDeletion, deactivateAccount, deleteAccount } from './account-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({ clearSession: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const unconfirmed = {
  ok: false,
  error: 'Could not confirm your account change. Check your account status before trying again.',
};
const receipt = {
  requestId: '131463a4-8d5c-4022-92a0-6a68d189cd2f',
  effectiveAt: '2026-12-21T12:00:00.123456Z',
  deactivatedNow: true,
};
beforeEach(() => vi.resetAllMocks());

it('clears the local session only after confirmed deactivation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ signedOutEverywhere: true, sessionsEnded: 1 });
  expect(await deactivateAccount(' fixture ')).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/deactivate', {
    method: 'POST',
    expectedStatus: 200,
    noRetry: true,
    body: { reason: 'fixture' },
  });
  expect(clearSession).toHaveBeenCalledOnce();
});

it.each([
  undefined,
  {},
  { signedOutEverywhere: false, sessionsEnded: 1 },
  { signedOutEverywhere: true, sessionsEnded: -1 },
])('keeps the local session when deactivation is unconfirmed %#', async (response) => {
  vi.mocked(api).mockResolvedValueOnce(response);
  expect(await deactivateAccount('')).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledOnce();
  expect(clearSession).not.toHaveBeenCalled();
});

it('confirms only a canonical scheduled deletion receipt', async () => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await deleteAccount('fixture-password', ' ')).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/deletion', {
    method: 'POST',
    expectedStatus: 202,
    noRetry: true,
    body: { password: 'fixture-password' },
  });
  expect(clearSession).toHaveBeenCalledOnce();
});

it.each([
  undefined,
  {},
  { ...receipt, requestId: 'not an id' },
  { ...receipt, effectiveAt: 'tomorrow' },
  { ...receipt, effectiveAt: '2026-02-29T12:00:00Z' },
  { ...receipt, deactivatedNow: false },
])('does not claim a deletion for a malformed receipt %#', async (response) => {
  vi.mocked(api).mockResolvedValueOnce(response);
  expect(await deleteAccount('fixture-password', '')).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledOnce();
  expect(clearSession).not.toHaveBeenCalled();
});

it('does not submit an empty deletion password', async () => {
  expect(await deleteAccount('', '')).toEqual({
    ok: false,
    error: 'Enter your password to confirm.',
  });
  expect(api).not.toHaveBeenCalled();
});

it('keeps confirmed credential denial and leaves local session unchanged', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Fixture denied.' } }, ''),
  );
  expect(await deleteAccount('fixture-password', '')).toEqual({
    ok: false,
    error: 'Fixture denied.',
    code: 'INVALID_CREDENTIALS',
  });
  expect(api).toHaveBeenCalledOnce();
  expect(clearSession).not.toHaveBeenCalled();
});

it('refreshes deletion status only after exact no-content cancellation', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await cancelDeletion()).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/deletion', {
    method: 'DELETE',
    expectedStatus: 204,
    noRetry: true,
  });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/account');
});

it.each([
  new Error('transport closed'),
  new ApiError(202, undefined, 'Not confirmed'),
  new ApiError(408, undefined, 'Fixture timeout'),
])('does not claim cancellation after an unknown result %#', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await cancelDeletion()).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
