import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { updateCommunity } from './community-actions';
import {
  communitySettingsBase,
  type CommunitySettingsScope,
} from '@/lib/community-settings-receipt';
import type { CommunityView } from '@/lib/types';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const owner = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const community: CommunityView = {
  id,
  ownerId: owner,
  slug: 'fixture-community',
  name: 'Before',
  description: 'Original details',
  category: 'Original category',
  visibility: 'PUBLIC',
  memberCount: 1,
  postCount: 0,
  approvalRequired: false,
  postApprovalRequired: true,
  memberInviteEnabled: true,
  viewerRole: 'OWNER',
  viewerRequestPending: false,
  viewerBanned: false,
  canRead: true,
  quarantined: false,
  createdAt: '2026-12-26T12:00:00Z',
};
const scope: CommunitySettingsScope = {
  communityId: id,
  slug: community.slug,
  viewerId: owner,
  base: communitySettingsBase(community),
};
const path = `/api/v1/communities/${id}`,
  read = { expectedStatus: 200, rejectRedirect: true };
function preflight(view = community) {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(view);
}
beforeEach(() => vi.resetAllMocks());
it('owner sparse title exact native200 preserves unrelated current privacy and post approval', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce({ ...community, name: 'After' });
  expect(await updateCommunity(scope, { name: ' After ' })).toEqual({
    ok: true,
    settings: { ...scope.base, name: 'After' },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: { name: 'After' },
    ...read,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it('private receipt forces actual approval, explicit text blank→null, invite flag exact; unchanged fields survive', async () => {
  const patch = {
    visibility: 'PRIVATE' as const,
    description: ' ',
    category: '',
    memberInviteEnabled: false,
  };
  preflight();
  vi.mocked(api).mockResolvedValueOnce({
    ...community,
    visibility: 'PRIVATE',
    description: undefined,
    category: undefined,
    approvalRequired: true,
    memberInviteEnabled: false,
  });
  expect(await updateCommunity(scope, patch)).toEqual({
    ok: true,
    settings: {
      ...scope.base,
      visibility: 'PRIVATE',
      description: null,
      category: null,
      approvalRequired: true,
      memberInviteEnabled: false,
    },
  });
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: { visibility: 'PRIVATE', description: '', category: '', memberInviteEnabled: false },
    ...read,
    noRetry: true,
  });
});
it('private approval false cannot accidentally bypass current privacy; stale role/base/identity never writes', async () => {
  expect(
    await updateCommunity(scope, { visibility: 'PRIVATE', approvalRequired: false }),
  ).toMatchObject({ ok: false });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await updateCommunity(scope, { name: 'After' })).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  for (const view of [
    { ...community, ownerId: other },
    { ...community, viewerRole: 'MODERATOR' as const },
    { ...community, visibility: 'RESTRICTED' as const },
    { ...community, postApprovalRequired: false },
    { ...community, name: 'Newer' },
    { ...community, slug: 'another' },
  ]) {
    vi.resetAllMocks();
    preflight(view);
    expect(await updateCommunity(scope, { name: 'After' })).toEqual({
      ok: false,
      unconfirmed: true,
    });
    expect(api).toHaveBeenCalledTimes(2);
  }
});
it.each([
  undefined,
  { ...community, name: 'Wrong' },
  { ...community, name: 'After', visibility: 'PRIVATE' },
  { ...community, name: 'After', approvalRequired: true },
  { ...community, name: 'After', postApprovalRequired: false },
  { ...community, name: 'After', memberInviteEnabled: false },
  { ...community, name: 'After', ownerId: other },
  { ...community, name: 'After', viewerRole: 'MODERATOR' },
  { ...community, name: 'After', slug: 'other' },
])('malformed/changed privacy receipt never falsely claims success: %j', async (bad) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(bad);
  expect(await updateCommunity(scope, { name: 'After' })).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
});
it('lost or scope conflict remains review-only and never replays; definite validation refusal distinct', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new TypeError('lost'));
  expect(await updateCommunity(scope, { name: 'After' })).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'No longer owner'));
  expect(await updateCommunity(scope, { name: 'After' })).toEqual({ ok: false, unconfirmed: true });
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid name'));
  expect(await updateCommunity(scope, { name: 'After' })).toMatchObject({
    ok: false,
    error: 'Invalid name',
  });
});
