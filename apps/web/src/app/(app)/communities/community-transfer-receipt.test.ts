import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { transferOwnership, type CommunityTransferScope } from './community-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const owner = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222',
  target = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444';
const scope: CommunityTransferScope = {
  communityId: id,
  slug: 'fixture-community',
  expectedViewerId: owner,
  newOwnerId: target,
  targetHandle: 'target-fixture',
  targetRole: 'MEMBER',
  cursor: 'opaque.+%/',
};
const community = {
  id,
  slug: scope.slug,
  ownerId: owner,
  viewerRole: 'OWNER',
  canRead: true,
  viewerBanned: false,
  quarantined: false,
};
const row = { userId: target, handle: scope.targetHandle, role: 'MEMBER' };
const transferred = { ...community, ownerId: target, viewerRole: 'MODERATOR' };
const read = { expectedStatus: 200, rejectRedirect: true };
const path = `/api/v1/communities/${id}`;
const rosterPath =
  path + '/members?' + new URLSearchParams({ limit: '30', cursor: scope.cursor! }).toString();
const invoke = () => transferOwnership(scope, '@target-fixture');
function prepare() {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce({ items: [row], nextCursor: null });
}
beforeEach(() => vi.resetAllMocks());

it('current owner and exact rendered authorized member page + typed address: native200 proves new owner and old actor moderator', async () => {
  prepare();
  vi.mocked(api).mockResolvedValueOnce(transferred);
  expect(await invoke()).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, rosterPath, read);
  expect(api).toHaveBeenNthCalledWith(4, path + '/owner', {
    method: 'POST',
    body: { newOwnerId: target },
    ...read,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('typed address mismatch, self transfer and malformed permanent address never write', async () => {
  expect(await transferOwnership(scope, '@different')).toMatchObject({ ok: false });
  expect(await transferOwnership({ ...scope, newOwnerId: owner }, '@target-fixture')).toMatchObject(
    { ok: false, unconfirmed: true },
  );
  expect(
    await transferOwnership({ ...scope, slug: '../invalid' }, '@target-fixture'),
  ).toMatchObject({ ok: false, unconfirmed: true });
  expect(api).not.toHaveBeenCalled();
});
it('retired actor/owner or guessed stale member/handle/role stops before write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await invoke()).toMatchObject({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  for (const bad of [
    { ...community, ownerId: other },
    { ...community, viewerRole: 'MODERATOR' },
    { ...community, slug: 'other' },
    { ...community, canRead: false },
    { ...community, quarantined: true },
  ]) {
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(bad);
    expect(await invoke()).toMatchObject({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(2);
  }
  for (const items of [
    [],
    [{ ...row, handle: 'renamed' }],
    [{ ...row, userId: other }],
    [{ ...row, role: 'MODERATOR' }],
    [row, row],
    [row, { ...row, handle: 'wrong' }],
  ]) {
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(community)
      .mockResolvedValueOnce({ items, nextCursor: null });
    expect(await invoke()).toMatchObject({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(3);
  }
});
it.each([
  undefined,
  { ...transferred, id: other },
  { ...transferred, ownerId: other },
  { ...transferred, viewerRole: 'OWNER' },
  { ...transferred, slug: 'wrong-community' },
  { ...transferred, canRead: false },
  { ...transferred, viewerBanned: true },
  { ...transferred, quarantined: true },
])('mismatched receipt is review-only, never replay: %j', async (bad) => {
  prepare();
  vi.mocked(api).mockResolvedValueOnce(bad);
  expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(4);
});
it('lost or stale authority response stays review-only, definite target validation refused', async () => {
  prepare();
  vi.mocked(api).mockRejectedValueOnce(new TypeError('lost'));
  expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  prepare();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'No longer owner'));
  expect(await invoke()).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  prepare();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(422, undefined, 'Not an active member'));
  expect(await invoke()).toEqual({ ok: false, error: 'Not an active member' });
});
