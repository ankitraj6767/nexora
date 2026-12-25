import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { ApiError } from '@/lib/api';
import { confirmPhone, requestPhone, removePhone } from './phone-actions';
import { readPhoneRequest, readPhoneState } from './phone-receipts';

const path = '/api/v1/auth/contact/phone';
const userId = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const changeId = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const phone = '+919876543210';
const password = 'fixture-password';
const code = '123456';
const mask = '+91••••••3210';
const oldMask = '+91••••••0088';
const own = { isSelf: true, userId };
const unset = { number: null, confirmWith: 'password' as const };
const existing = { number: oldMask, confirmWith: 'password' as const };
const status = (number: string | null) => ({
  available: true,
  number,
  lastDigits: number?.slice(-2),
  confirmWith: 'password',
});
const exact = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
const preflight = (number: string | null) =>
  mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(status(number));
const confirm = () => confirmPhone(userId, unset, null, phone, code, password);
const requestReceipt = {
  validFor: 'PT10M',
  notice: 'If that number is available, a code is on its way.',
};

beforeEach(() => vi.resetAllMocks());

describe('owner-bound phone request', () => {
  it('accepts omitted first-number change id but requires exact replacement id', async () => {
    preflight(null).mockResolvedValueOnce(requestReceipt);
    expect(await requestPhone(userId, unset, phone, password)).toEqual({
      ok: true,
      changeId: null,
      notice: requestReceipt.notice,
    });
    preflight(oldMask).mockResolvedValueOnce({ ...requestReceipt, changeId });
    expect(await requestPhone(userId, existing, phone, password)).toEqual({
      ok: true,
      changeId,
      notice: requestReceipt.notice,
    });
    preflight(oldMask).mockResolvedValueOnce(requestReceipt);
    expect(await requestPhone(userId, existing, phone, password)).toEqual({
      ok: false,
      code: 'PHONE_REQUEST_UNCONFIRMED',
    });
    preflight(null).mockResolvedValueOnce({ ...requestReceipt, changeId });
    expect(await requestPhone(userId, unset, phone, password)).toEqual({
      ok: false,
      code: 'PHONE_REQUEST_UNCONFIRMED',
    });
  });

  it('refuses foreign account or changed phone state without writing', async () => {
    mocks.api.mockResolvedValueOnce({ isSelf: true, userId: other });
    expect(await requestPhone(userId, unset, phone, password)).toEqual({
      ok: false,
      code: 'PHONE_OWNER_STALE',
    });
    expect(mocks.api).toHaveBeenCalledTimes(1);
    mocks.api.mockReset();
    preflight(oldMask);
    expect(await requestPhone(userId, unset, phone, password)).toEqual({
      ok: false,
      code: 'PHONE_OWNER_STALE',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
});

describe('exact phone completion and authoritative masked readback', () => {
  it('dispatches once and attaches only an authenticated mask from the confirmed current state', async () => {
    preflight(null)
      .mockResolvedValueOnce({ otherSessionsEnded: 2 })
      .mockResolvedValueOnce(status(mask));
    expect(await confirm()).toEqual({ ok: true, otherSessionsEnded: 2, maskedNumber: mask });
    expect(mocks.api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
      ...exact,
      boundedJsonBytes: 65536,
    });
    expect(mocks.api).toHaveBeenNthCalledWith(2, path, { ...exact, boundedJsonBytes: 4096 });
    expect(mocks.api).toHaveBeenNthCalledWith(3, path + '/confirm', {
      ...exact,
      method: 'POST',
      body: { changeId: undefined, phone, code, currentPassword: password },
    });
    expect(mocks.api).toHaveBeenNthCalledWith(
      4,
      path,
      expect.objectContaining({ ...exact, boundedJsonBytes: 4096 }),
    );
    expect(mocks.api).toHaveBeenCalledTimes(4);
    expect(mocks.revalidate).toHaveBeenCalledWith('/settings/security');
  });

  it.each([undefined, {}, { otherSessionsEnded: -1 }, { otherSessionsEnded: '0' }])(
    'does not infer success or read back after a malformed confirmation',
    async (bad) => {
      preflight(null).mockResolvedValueOnce(bad);
      expect(await confirm()).toEqual({ ok: false, code: 'PHONE_CONFIRM_UNCONFIRMED' });
      expect(mocks.api).toHaveBeenCalledTimes(3);
      expect(mocks.revalidate).not.toHaveBeenCalled();
    },
  );

  it.each([
    { available: false, number: mask },
    status(null),
    status('raw fixture'),
    { ...status(mask), lastDigits: '99' },
  ])(
    'preserves the positive zero count but withholds malformed or unavailable mask',
    async (bad) => {
      preflight(null).mockResolvedValueOnce({ otherSessionsEnded: 0 }).mockResolvedValueOnce(bad);
      expect(await confirm()).toEqual({ ok: true, otherSessionsEnded: 0 });
      expect(mocks.api).toHaveBeenCalledTimes(4);
    },
  );

  it('does not manufacture failure or retry when readback is unavailable', async () => {
    preflight(null)
      .mockResolvedValueOnce({ otherSessionsEnded: 0 })
      .mockRejectedValueOnce(new ApiError(401, undefined, 'expired'));
    expect(await confirm()).toEqual({ ok: true, otherSessionsEnded: 0 });
    expect(mocks.api).toHaveBeenCalledTimes(4);
  });

  it('preserves only explicit step-up refusal and treats transport loss as uncertain', async () => {
    preflight(null).mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm.' } }, ''),
    );
    expect(await confirm()).toMatchObject({ ok: false, code: 'STEP_UP_REQUIRED' });
    expect(mocks.api).toHaveBeenCalledTimes(3);
    mocks.api.mockReset();
    preflight(null).mockRejectedValueOnce(new Error('transport lost'));
    expect(await confirm()).toEqual({ ok: false, code: 'PHONE_CONFIRM_UNCONFIRMED' });
    expect(mocks.api).toHaveBeenCalledTimes(3);
  });
});

describe('removal', () => {
  it('requires the known current mask and exact no-retry 204 call', async () => {
    preflight(oldMask).mockResolvedValueOnce(undefined);
    expect(await removePhone(userId, existing, password)).toEqual({ ok: true });
    expect(mocks.api).toHaveBeenNthCalledWith(3, path + '/remove', {
      ...exact,
      expectedStatus: 204,
      method: 'POST',
      body: { currentPassword: password },
    });
    mocks.api.mockReset();
    preflight(null);
    expect(await removePhone(userId, existing, password)).toEqual({
      ok: false,
      code: 'PHONE_OWNER_STALE',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });

  it('does not retry uncertain removal', async () => {
    preflight(oldMask).mockRejectedValueOnce(new ApiError(200, undefined, 'wrong status'));
    expect(await removePhone(userId, existing, password)).toEqual({
      ok: false,
      code: 'PHONE_REMOVE_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(3);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});

it('requires positive duration, valid mask and appropriate nullable invitation id', () => {
  expect(readPhoneRequest({ ...requestReceipt, validFor: 'PT0S' }, false)).toBeNull();
  expect(readPhoneRequest({ ...requestReceipt, changeId }, false)).toBeNull();
  expect(readPhoneState(status(mask))).toEqual({ number: mask, confirmWith: 'password' });
  expect(readPhoneState(status('unmasked'))).toBeNull();
});
