import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkCreationOwner, createCommunity } from './actions';
import { createBody, type CommunityDraft } from './create-receipt';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002',
  id = '00000000-0000-4000-8000-000000000003';
const draft: CommunityDraft = {
  slug: 'fixture-community',
  name: ' Synthetic group ',
  description: ' Description ',
  category: ' Music ',
  visibility: 'PRIVATE',
  approvalRequired: false,
  postApprovalRequired: true,
  memberInviteEnabled: false,
};
const body = createBody(draft)!;
const me = { isSelf: true, userId: actor };
const created = {
  ...body,
  id,
  ownerId: actor,
  viewerRole: 'OWNER',
  memberCount: 1,
  postCount: 0,
  viewerRequestPending: false,
  viewerBanned: false,
  canRead: true,
  quarantined: false,
  createdAt: '2027-01-02T00:00:00Z',
};
beforeEach(() => vi.resetAllMocks());
it('exact native own creation forces private approval and sends other explicit settings once', async () => {
  vi.mocked(api).mockResolvedValueOnce(me).mockResolvedValueOnce(created);
  expect(await createCommunity(actor, draft)).toEqual({ saved: { id, slug: draft.slug } });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    method: 'GET',
    cache: 'no-store',
    expectedStatus: 200,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/communities', {
    method: 'POST',
    body: {
      slug: draft.slug,
      name: 'Synthetic group',
      description: 'Description',
      category: 'Music',
      visibility: 'PRIVATE',
      approvalRequired: true,
      postApprovalRequired: true,
      memberInviteEnabled: false,
    },
    expectedStatus: 201,
    noRetry: true,
  });
});
it.each([
  { slug: 'UPPER' },
  { slug: 'fixture\n' },
  { name: '\u2003' },
  { name: '😀'.repeat(61) },
  { description: 'x'.repeat(2001) },
  { category: 'x'.repeat(49) },
  { visibility: '' },
])('invalid draft %j never performs a read or write', async (patch) => {
  expect(await createCommunity(actor, { ...draft, ...patch } as CommunityDraft)).toHaveProperty(
    'error',
  );
  expect(api).not.toHaveBeenCalled();
});
it('valid native NBSP-only name and optional text keep native exact semantics', () => {
  expect(
    createBody({
      ...draft,
      name: '\u00a0',
      description: ' ',
      category: '\u00a0',
      visibility: 'RESTRICTED',
    }),
  ).toMatchObject({ name: '\u00a0', description: '', category: '\u00a0', approvalRequired: false });
});
it.each([{ userId: other, isSelf: true }, { userId: actor, isSelf: false }, null])(
  'wrong current self %j never writes',
  async (raw) => {
    vi.mocked(api).mockResolvedValueOnce(raw);
    expect(await createCommunity(actor, draft)).toMatchObject({ check: true });
    expect(api).toHaveBeenCalledTimes(1);
  },
);
it.each([
  { ownerId: other },
  { id: 'bad' },
  { slug: 'other' },
  { visibility: 'PUBLIC' },
  { approvalRequired: false },
  { postApprovalRequired: false },
  { memberInviteEnabled: true },
  { memberCount: 2 },
  { viewerRole: 'MEMBER' },
  { canRead: false },
  { name: 'wrong' },
  { createdAt: '2027-01-02' },
])('wrong creation receipt %j remains unconfirmed, no replay', async (patch) => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...created, ...patch });
  expect(await createCommunity(actor, draft)).toMatchObject({ check: true });
  expect(api).toHaveBeenCalledTimes(2);
});
it('ambiguous transport retains unknown and review confirms only current actor, not creation by slug', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(Error('transport'))
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ isSelf: true, userId: other });
  expect(await createCommunity(actor, draft)).toMatchObject({ check: true });
  expect(await checkCreationOwner(actor)).toBe(true);
  expect(await checkCreationOwner(actor)).toBe(false);
  expect(vi.mocked(api).mock.calls.filter(([path]) => path === '/api/v1/communities')).toHaveLength(
    1,
  );
});
it('ordinary known conflict preserves a correctable error rather than claiming success', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(new ApiError(409, undefined, 'Address already reserved'));
  expect(await createCommunity(actor, draft)).toEqual({
    error: 'Address already reserved',
    fieldErrors: {},
  });
  expect(api).toHaveBeenCalledTimes(2);
});
