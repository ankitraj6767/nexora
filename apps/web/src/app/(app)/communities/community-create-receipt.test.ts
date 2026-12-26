import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { createCommunity } from './community-actions';
import { communityCreateBody, type CommunityCreateDraft } from '@/lib/community-create-receipt';
import type { CommunityView } from '@/lib/types';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const owner = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const draft: CommunityCreateDraft = {
  expectedViewerId: owner,
  slug: 'private-fixture',
  name: ' Private Fixture ',
  description: ' Description ',
  visibility: 'PRIVATE',
  category: ' Category ',
  approvalRequired: false,
  memberInviteEnabled: false,
};
const body = communityCreateBody(draft)!;
const receipt: CommunityView = {
  id,
  ownerId: owner,
  slug: body.slug,
  name: body.name,
  description: body.description,
  visibility: 'PRIVATE',
  category: body.category,
  memberCount: 1,
  postCount: 0,
  approvalRequired: true,
  postApprovalRequired: false,
  memberInviteEnabled: false,
  viewerRole: 'OWNER',
  viewerRequestPending: false,
  viewerBanned: false,
  canRead: true,
  quarantined: false,
  createdAt: '2026-12-26T12:00:00Z',
};
beforeEach(() => vi.resetAllMocks());
it('exact current owner native201 private receipt forces approval and mirrors actual invite flag; only safe address/id returned', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(receipt);
  expect(await createCommunity(draft)).toEqual({ ok: true, communityId: id, slug: draft.slug });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/communities', {
    method: 'POST',
    body: {
      slug: 'private-fixture',
      name: 'Private Fixture',
      description: 'Description',
      visibility: 'PRIVATE',
      category: 'Category',
      approvalRequired: true,
      memberInviteEnabled: false,
    },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  undefined,
  { ...receipt, id: 'bad' },
  { ...receipt, slug: 'another-address' },
  { ...receipt, ownerId: other },
  { ...receipt, viewerRole: 'MEMBER' },
  { ...receipt, visibility: 'PUBLIC' },
  { ...receipt, approvalRequired: false },
  { ...receipt, postApprovalRequired: true },
  { ...receipt, memberInviteEnabled: true },
  { ...receipt, canRead: false },
  { ...receipt, quarantined: true },
  { ...receipt, viewerBanned: true },
  { ...receipt, viewerRequestPending: true },
  { ...receipt, memberCount: 0 },
  { ...receipt, name: 'Wrong' },
  { ...receipt, description: undefined },
  { ...receipt, category: 'Other' },
])(
  'malformed or mismatched created community is unconfirmed, no replay or unchecked redirect: %j',
  async (bad) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(bad);
    expect(await createCommunity(draft)).toEqual({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('never repairs permanent slug or writes from invalid old actor; owner read and lost response review-only', async () => {
  for (const slug of ['UPPER', ' ../path', 'short-', 'two spaces', 'ab'])
    expect(await createCommunity({ ...draft, slug })).toEqual({ ok: false });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await createCommunity(draft)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new TypeError('lost'));
  expect(await createCommunity(draft)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(2);
});
it('public optional blanks omitted and approval/invite chosen settings preserved; slug conflict definite refusal', async () => {
  const ordinary = {
    ...draft,
    visibility: 'PUBLIC' as const,
    description: ' ',
    category: ' ',
    approvalRequired: false,
    memberInviteEnabled: true,
  };
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({
      ...receipt,
      visibility: 'PUBLIC',
      description: undefined,
      category: undefined,
      approvalRequired: false,
      memberInviteEnabled: true,
    });
  expect(await createCommunity(ordinary)).toEqual({ ok: true, communityId: id, slug: draft.slug });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/communities', {
    method: 'POST',
    body: {
      slug: draft.slug,
      name: body.name,
      visibility: 'PUBLIC',
      approvalRequired: false,
      memberInviteEnabled: true,
    },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(409, undefined, 'Address already reserved'));
  expect(await createCommunity(ordinary)).toEqual({ ok: false, error: 'Address already reserved' });
});
