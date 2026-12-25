import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ api: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));

import { ApiError } from '@/lib/api';
import { checkHandle, changeHandle } from './handle-actions';
import { normaliseHandle, readAvailability, readChanged } from './handle-receipts';

const userId = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const current = 'old_name';
const wanted = 'new_name';
const next = '2099-01-02T00:00:00.123456Z';
const own = { userId, handle: current, isSelf: true };
const available = { handle: wanted, available: true, suggestions: [], nextChangeAt: null };
const changed = { userId, handle: wanted, previousHandle: current, nextChangeAt: next };
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true, boundedJsonBytes: 65536 };

beforeEach(() => vi.resetAllMocks());

describe('own handle actions', () => {
  it('uses the authenticated owner-specific availability endpoint and retains a genuine cooldown', async () => {
    mocks.api
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({ ...available, nextChangeAt: next });
    expect(await checkHandle(userId, current, wanted)).toMatchObject({
      kind: 'checked',
      availability: { handle: wanted, available: true, nextChangeAt: next },
    });
    expect(mocks.api.mock.calls).toEqual([
      ['/api/v1/users/me', exact],
      [`/api/v1/users/handles/${wanted}/availability`, exact],
    ]);
  });

  it('never dispatches a change for a stale, foreign or malformed current profile', async () => {
    for (const profile of [
      { ...own, userId: other },
      { ...own, handle: 'different' },
      { ...own, isSelf: false },
      null,
    ]) {
      mocks.api.mockReset().mockResolvedValueOnce(profile);
      expect(await changeHandle(userId, current, wanted)).toEqual({ kind: 'stale' });
      expect(mocks.api).toHaveBeenCalledTimes(1);
    }
    expect(await changeHandle(userId, current, 'invalid/handle')).toEqual({ kind: 'invalid' });
  });

  it('accepts exactly the requested mutation once and invalidates only after confirmation', async () => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(changed);
    expect(await changeHandle(userId, current, wanted)).toEqual({
      kind: 'changed',
      receipt: { handle: wanted, previousHandle: current, nextChangeAt: next },
    });
    expect(mocks.api.mock.calls).toEqual([
      ['/api/v1/users/me', exact],
      ['/api/v1/users/me/handle', { ...exact, method: 'PATCH', body: { handle: wanted } }],
    ]);
    expect(mocks.revalidate).toHaveBeenCalledWith('/settings/profile');
    expect(mocks.revalidate).toHaveBeenCalledWith('/u/old_name');
    expect(mocks.revalidate).toHaveBeenCalledWith('/u/new_name');
  });

  it.each([
    undefined,
    { ...changed, userId: other },
    { ...changed, handle: current },
    { ...changed, previousHandle: 'different' },
    { ...changed, nextChangeAt: '2099-02-30T00:00:00Z' },
  ])('does not treat a malformed or foreign receipt as successful', async (bad) => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await changeHandle(userId, current, wanted)).toEqual({ kind: 'unconfirmed' });
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it('does not retry a transport failure, timeout, or explicit refusal', async () => {
    for (const [error, kind] of [
      [new Error('connection lost'), 'unconfirmed'],
      [new ApiError(408, undefined, 'timeout'), 'unconfirmed'],
      [new ApiError(422, undefined, 'cooldown'), 'refused'],
      [new ApiError(429, undefined, 'limit'), 'rateLimited'],
    ] as const) {
      mocks.api.mockReset().mockResolvedValueOnce(own).mockRejectedValueOnce(error);
      expect(await changeHandle(userId, current, wanted)).toEqual({ kind });
      expect(mocks.api).toHaveBeenCalledTimes(2);
      expect(mocks.revalidate).not.toHaveBeenCalled();
    }
  });
});

describe('handle receipt parsing', () => {
  it('normalises visible handle notation but does not invent suggestions or dates', () => {
    expect(normaliseHandle(' @New_Name ')).toBe(wanted);
    expect(readAvailability(available, wanted)).toMatchObject({ available: true, reason: null });
    expect(readAvailability({ ...available, handle: 'different' }, wanted)).toBeNull();
    expect(readAvailability({ ...available, available: false }, wanted)).toBeNull();
    expect(readAvailability({ ...available, nextChangeAt: 'not a date' }, wanted)).toBeNull();
    expect(readAvailability({ ...available, suggestions: ['bad/route'] }, wanted)).toBeNull();
    expect(readChanged(changed, userId, current, wanted)).toMatchObject({ handle: wanted });
  });
});
