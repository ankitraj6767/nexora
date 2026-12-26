import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { cancelEvent } from './event-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const actor = '11111111-1111-4111-8111-111111111111';
const host = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const reason = 'Fixture cancellation reason';
const before = { id, hostId: host, canManage: true, state: 'SCHEDULED' };
const after = { ...before, state: 'CANCELLED', cancelReason: reason };
const path = `/api/v1/events/${id}`;
const read = { expectedStatus: 200, rejectRedirect: true };
const invoke = () => cancelEvent(id, ` ${reason} `, actor, host);
beforeEach(() => vi.resetAllMocks());

it('exact current cohost allowed, accepts only exact native 200 cancelled receipt and reason', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce(after);
  expect(await invoke()).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, path + '/cancel', {
    method: 'POST',
    body: { reason },
    ...read,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  undefined,
  { ...after, id: other },
  { ...after, hostId: other },
  { ...after, canManage: false },
  { ...after, state: 'SCHEDULED' },
  { ...after, cancelReason: 'Different already-cancelled reason' },
])('malformed or stale current receipt does not confirm another cancellation: %j', async (bad) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce(bad);
  expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
});
it('changed viewer or current lost management, changed host or already cancelled stops before any write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  for (const bad of [
    { ...before, canManage: false },
    { ...before, hostId: other },
    { ...before, state: 'CANCELLED' },
  ]) {
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(bad);
    expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(2);
  }
});
it('lost or stale-conflict write never retries, definite validation can be corrected', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(before)
    .mockRejectedValueOnce(new TypeError('lost'));
  expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(before)
    .mockRejectedValueOnce(new ApiError(409, undefined, 'Conflict'));
  expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(before)
    .mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid reason'));
  expect(await invoke()).toMatchObject({ ok: false, error: 'Invalid reason' });
  expect(api).toHaveBeenCalledTimes(3);
});
