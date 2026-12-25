import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { requestExport } from './account-actions';

vi.mock('../security/step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(() => Promise.resolve({ ok: true })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({ clearSession: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const requestId = '0195cbb9-ec7a-7501-b234-2ed90fd4c209';
const created = { requestId, status: 'RECEIVED', created: true };
const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.resetAllMocks();
});

describe('export request acknowledgement', () => {
  it.each([
    [created, false],
    [{ ...created, created: false }, true],
    [{ ...created, status: 'VERIFIED', created: false }, true],
    [{ ...created, status: 'IN_PROGRESS', created: false }, true],
  ])('accepts the exact pending receipt %j', async (receipt, alreadyQueued) => {
    apiMock.mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve(receipt);
    });
    expect(await requestExport('fixture-owner', 'fixture-binding')).toEqual({
      ok: true,
      alreadyQueued,
    });
    expect(apiMock).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/export', {
      method: 'POST',
      expectedStatus: 202,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: apiMock.mock.calls[0]?.[1]?.onHeaders,
    });
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/account');
  });

  it.each([
    undefined,
    {},
    { ...created, requestId: 'not-an-id' },
    { ...created, requestId: '00000000-0000-0000-0000-000000000000' },
    { ...created, created: 'false' },
    { ...created, status: 'COMPLETED' },
    { ...created, status: 'VERIFIED' },
    { ...created, status: 'reCeived' },
  ])('does not confirm a malformed or contradictory receipt: %j', async (receipt) => {
    apiMock.mockResolvedValueOnce(receipt);
    expect(await requestExport('fixture-owner', 'fixture-binding')).toEqual({
      ok: false,
      unconfirmed: true,
    });
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('does not retry when the result could be lost after acceptance', async () => {
    apiMock.mockRejectedValueOnce(new SyntaxError('unreadable'));
    expect(await requestExport('fixture-owner', 'fixture-binding')).toEqual({
      ok: false,
      unconfirmed: true,
    });
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it('preserves a definitive denial without claiming a request was queued', async () => {
    apiMock.mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    );
    expect(await requestExport('fixture-owner', 'fixture-binding')).toMatchObject({
      ok: false,
      error: 'Denied',
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([200, 204, 408, 503])('treats ambiguous status %i as unconfirmed', async (status) => {
    apiMock.mockRejectedValueOnce(new ApiError(status, undefined, 'uncertain'));
    expect(await requestExport('fixture-owner', 'fixture-binding')).toEqual({
      ok: false,
      unconfirmed: true,
    });
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
