import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { changeGraphFollowState, readGraphFollowState } from './graph-inline-follow-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const target = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const none = { following: false, pending: false };
const active = { following: true, pending: false };
const waiting = { following: false, pending: true };
const nativeNone = { following: false, followPending: false };
const nativeActive = { following: true, followPending: false };
const ownerRead = ['/api/v1/users/me', scope];
const relationshipRead = [`/api/v1/graph/relationship/${target}`, scope];
const followWrite = [`/api/v1/graph/follows/${target}`, { ...scope, method: 'POST' }];
const unfollowWrite = [
  `/api/v1/graph/follows/${target}`,
  { method: 'DELETE', expectedStatus: 204, noRetry: true, rejectRedirect: true },
];
beforeEach(() => vi.resetAllMocks());
it.each([
  [false, false],
  [true, false],
  [false, true],
])('exact selected relationship read preserves native state %s/%s', async (following, pending) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ following, followPending: pending });
  await expect(readGraphFollowState(target, owner)).resolves.toEqual({
    kind: 'ready',
    state: { following, pending },
  });
  expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead]);
});
it.each([
  null,
  {},
  { following: true, followPending: true },
  { following: false, followPending: 'false' },
])('malformed relationship receipt never guesses Follow state %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(receipt);
  await expect(readGraphFollowState(target, owner)).resolves.toEqual({ kind: 'unavailable' });
  expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead]);
});
it.each([
  [true, false],
  [false, true],
])(
  'native exact POST200 exclusive follow receipt preserves pending vs active %s/%s',
  async (following, pending) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(nativeNone)
      .mockResolvedValueOnce({ following, pending });
    await expect(changeGraphFollowState(target, owner, 'follow', none)).resolves.toEqual({
      kind: 'ready',
      state: { following, pending },
    });
    expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead, followWrite]);
  },
);
it.each([{}, { following: false, pending: false }, { following: true, pending: true }, null])(
  'malformed native POST success cannot confirm or replay %j',
  async (receipt) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(nativeNone)
      .mockResolvedValueOnce(receipt);
    await expect(changeGraphFollowState(target, owner, 'follow', none)).resolves.toEqual({
      kind: 'unavailable',
    });
    expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead, followWrite]);
  },
);
it('native exact DELETE204 confirms no outgoing follow or request, one attempt only', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(nativeActive)
    .mockResolvedValueOnce(undefined);
  await expect(changeGraphFollowState(target, owner, 'unfollow', active)).resolves.toEqual({
    kind: 'ready',
    state: { following: false, pending: false },
  });
  expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead, unfollowWrite]);
});
it.each([200, 202, 409, 503])(
  'missing exact DELETE204 from native %i remains unknown, no replay',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(nativeActive)
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Synthetic unavailable'));
    await expect(changeGraphFollowState(target, owner, 'unfollow', active)).resolves.toEqual({
      kind: 'unavailable',
    });
    expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead, unfollowWrite]);
  },
);
it('invalid/self/changed owner or unavailable owner preflight prevents target read and mutation', async () => {
  await expect(readGraphFollowState(owner, owner)).resolves.toEqual({ kind: 'retired' });
  await expect(changeGraphFollowState('invalid', owner, 'follow', none)).resolves.toEqual({
    kind: 'retired',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  await expect(changeGraphFollowState(target, owner, 'follow', none)).resolves.toEqual({
    kind: 'retired',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(...ownerRead);
  vi.resetAllMocks();
  vi.mocked(api).mockRejectedValueOnce(new Error('Synthetic owner read unavailable'));
  await expect(readGraphFollowState(target, owner)).resolves.toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledExactlyOnceWith(...ownerRead);
});

it.each([
  { expected: waiting, current: nativeActive, operation: 'unfollow' as const },
  { expected: active, current: nativeNone, operation: 'unfollow' as const },
  {
    expected: none,
    current: { following: false, followPending: true },
    operation: 'follow' as const,
  },
])(
  'rechecks the selected exact relationship and refuses stale opposite intent without any mutation %j',
  async ({ expected, current, operation }) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(current);
    await expect(changeGraphFollowState(target, owner, operation, expected)).resolves.toEqual({
      kind: 'changed',
    });
    expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead]);
  },
);
it('invalid expected intent or malformed/unavailable current reread never dispatches the mutation', async () => {
  await expect(changeGraphFollowState(target, owner, 'unfollow', none)).resolves.toEqual({
    kind: 'unavailable',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ following: true, followPending: true });
  await expect(changeGraphFollowState(target, owner, 'unfollow', active)).resolves.toEqual({
    kind: 'unavailable',
  });
  expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead]);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Synthetic relationship unavailable'));
  await expect(changeGraphFollowState(target, owner, 'follow', none)).resolves.toEqual({
    kind: 'unavailable',
  });
  expect(vi.mocked(api).mock.calls).toEqual([ownerRead, relationshipRead]);
});
