import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { confirmPhone } from './security-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/session', () => ({ clearSession: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const phoneStatus = '/api/v1/auth/contact/phone';
const maskedNumber = '+99••••••0000';
const confirm = () => confirmPhone(null, 'fixture-input', 'fixture-code', 'fixture-prompt');
beforeEach(() => vi.resetAllMocks());

it('attaches only a post-confirmation authorized server mask to the positive receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ otherSessionsEnded: 2 })
    .mockResolvedValueOnce({ available: true, number: maskedNumber, extra: 'ignored' });
  expect(await confirm()).toEqual({ ok: true, otherSessionsEnded: 2, maskedNumber });
  expect(api).toHaveBeenNthCalledWith(1, phoneStatus + '/confirm', {
    method: 'POST',
    body: {
      changeId: undefined,
      phone: 'fixture-input',
      code: 'fixture-code',
      currentPassword: 'fixture-prompt',
    },
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    phoneStatus,
    expect.objectContaining({ cache: 'no-store', noRetry: true }),
  );
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/security');
});

it('retains the existing denied outcome without doing a readback', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Fixture refusal.' } }, ''),
  );
  expect(await confirm()).toEqual({ ok: false, code: 'FORBIDDEN', error: 'Fixture refusal.' });
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  { available: false, number: maskedNumber },
  { available: true, number: null },
  { available: true, number: 'nonmasked fixture response' },
  { available: true, number: maskedNumber + '1' },
])('does not promote an unavailable or malformed status projection %#', async (status) => {
  vi.mocked(api).mockResolvedValueOnce({ otherSessionsEnded: 0 }).mockResolvedValueOnce(status);
  expect(await confirm()).toEqual({ ok: true, otherSessionsEnded: 0 });
  expect(api).toHaveBeenCalledTimes(2);
});

it('does not manufacture failure or retry the write when the authenticated read is unavailable', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ otherSessionsEnded: 0 })
    .mockRejectedValueOnce(new ApiError(401, undefined, 'Fixture read expired.'));
  expect(await confirm()).toEqual({ ok: true, otherSessionsEnded: 0 });
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/security');
});
