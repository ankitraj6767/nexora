import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import {
  follow,
  unfollow,
  sendFriendRequest,
  cancelFriendRequest,
  acceptFriendRequest,
  approveFollowRequest,
  rejectFollowRequest,
} from './graph-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const target = '0191bedb-95c0-7000-8000-000000000001';
const request = '0191bedb-95c0-7000-8000-000000000002';
const unknown = { ok: false, code: 'RELATIONSHIP_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());

it.each([false, true])(
  'accepts only complementary native follow booleans, pending: %s',
  async (pending) => {
    vi.mocked(api).mockResolvedValueOnce({ following: !pending, pending });
    expect(await follow(target, 'fixture')).toEqual({ ok: true, pending });
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/graph/follows/${target}`, {
      method: 'POST',
      expectedStatus: 200,
    });
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  },
);
it.each([
  undefined,
  null,
  {},
  { following: true },
  { following: false, pending: false },
  { following: true, pending: true },
  { following: true, pending: 'false' },
])('never confirms malformed or contradictory follow acknowledgement %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await follow(target, 'fixture')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each(['PENDING', 'ACCEPTED'] as const)(
  'accepts the real 201 friend receipt for %s',
  async (state) => {
    vi.mocked(api).mockResolvedValueOnce({ state, requestId: request });
    expect(await sendFriendRequest(target, 'fixture')).toEqual({
      ok: true,
      state,
      requestId: request,
    });
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/graph/friend-requests/${target}`, {
      method: 'POST',
      expectedStatus: 201,
    });
  },
);
it.each([
  undefined,
  {},
  { state: 'PENDING' },
  { state: 'PENDING', requestId: 'not-a-uuid' },
  { state: 'PENDING', requestId: target },
  { state: 'DECLINED', requestId: request },
])('does not infer friend state or use invalid request ID %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await sendFriendRequest(target, 'fixture')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([202, 206, 408, 500, 503])(
  'an ambiguous HTTP %s neither confirms nor automatically replays a relationship mutation',
  async (status) => {
    vi.mocked(api)
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Unavailable'))
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Unavailable'));
    expect(await follow(target)).toEqual(unknown);
    expect(await sendFriendRequest(target)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it('an explicit refusal is distinct from an unconfirmed write', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Not permitted' } }, ''),
  );
  expect(await follow(target)).toEqual({ ok: false, code: 'FORBIDDEN', error: 'Not permitted' });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('withdraws only explicit own request ID with exact 204 response and accepts existing pending follows by their target', async () => {
  vi.mocked(api).mockResolvedValue(undefined);
  expect(await cancelFriendRequest(request, 'fixture')).toEqual({ ok: true });
  expect(await unfollow(target, 'fixture')).toEqual({ ok: true });
  expect(await acceptFriendRequest(request, 'fixture')).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, `/api/v1/graph/friend-requests/${request}`, {
    method: 'DELETE',
    expectedStatus: 204,
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/graph/follows/${target}`, {
    method: 'DELETE',
    expectedStatus: 204,
  });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/graph/friend-requests/${request}/accept`, {
    method: 'POST',
    expectedStatus: 204,
  });
});

it('requires exact no-content approval/rejection receipts keyed to the follow edge', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new ApiError(202, undefined, 'Not confirmed'));
  expect(await approveFollowRequest(request)).toEqual({ ok: true });
  expect(await rejectFollowRequest(request)).toEqual(unknown);
  expect(api).toHaveBeenNthCalledWith(1, `/api/v1/graph/follow-requests/${request}/approve`, {
    method: 'POST',
    expectedStatus: 204,
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/graph/follow-requests/${request}`, {
    method: 'DELETE',
    expectedStatus: 204,
  });
  expect(revalidatePath).toHaveBeenCalledTimes(2);
});
