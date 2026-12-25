import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { inviteToCommunity } from './community-actions';
import { canInviteCommunity } from '@/lib/communities';
import type { CommunityView } from '@/lib/types';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const community = uuid('1'),
  viewer = uuid('2'),
  target = uuid('3'),
  inviteId = uuid('4');
const endpoint = `/api/v1/communities/${community}/invites`;
const unknown = { ok: false, code: 'INVITE_UNCONFIRMED' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it('actual member invite returns exact 201 receipt identity only', async () => {
  vi.mocked(api).mockResolvedValueOnce({ inviteId });
  expect(await inviteToCommunity(community, target, viewer)).toEqual({ ok: true, inviteId });
  expect(api).toHaveBeenNthCalledWith(2, endpoint, {
    method: 'POST',
    body: { userId: target },
    expectedStatus: 201,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([null, {}, { inviteId: 'missing' }, { inviteId: null }])(
  'malformed invitation response stays unconfirmed %j',
  async (receipt) => {
    vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await inviteToCommunity(community, target, viewer)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it.each([
  new ApiError(202, undefined, 'unexpected status'),
  new ApiError(409, undefined, 'conflict'),
  new Error('lost'),
])('unknown invitation outcome no replay', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await inviteToCommunity(community, target, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('backend denial stays refusal, no hidden profile data', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(404, { error: { code: 'USER_NOT_FOUND', message: 'Unavailable' } }, 'Unavailable'),
  );
  expect(await inviteToCommunity(community, target, viewer)).toEqual({
    ok: false,
    error: 'Unavailable',
    code: 'USER_NOT_FOUND',
  });
});
it('changed viewer cannot send invite from stale page', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: target });
  expect(await inviteToCommunity(community, target, viewer)).toEqual({
    ok: false,
    code: 'COMMUNITY_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
});
it('no self invite or invalid opaque ID', async () => {
  expect(await inviteToCommunity(community, viewer, viewer)).toEqual({
    ok: false,
    code: 'VALIDATION_FAILED',
  });
  expect(await inviteToCommunity('invalid', target, viewer)).toEqual({
    ok: false,
    code: 'VALIDATION_FAILED',
  });
  expect(api).not.toHaveBeenCalled();
});
const base = {
  id: community,
  viewerBanned: false,
  viewerRequestPending: false,
  quarantined: false,
  memberInviteEnabled: true,
} as CommunityView;
it.each([
  [undefined, true, false, false, false],
  ['MEMBER', true, false, false, true],
  ['MEMBER', false, false, false, false],
  ['OWNER', false, false, false, true],
  ['MODERATOR', false, false, false, true],
  ['OWNER', true, true, false, false],
  ['MEMBER', true, false, true, false],
] as const)(
  'invite picker visibility follows actual role/switch/quarantine/ban %s %s %s %s',
  (role, enabled, quarantined, banned, allowed) => {
    expect(
      canInviteCommunity({
        ...base,
        viewerRole: role,
        memberInviteEnabled: enabled,
        quarantined,
        viewerBanned: banned,
      }),
    ).toBe(allowed);
  },
);
