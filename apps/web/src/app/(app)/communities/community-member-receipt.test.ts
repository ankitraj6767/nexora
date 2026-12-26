import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { mutateCommunityMember } from './community-member-actions';
import type { MemberScope, MemberCommand } from '@/lib/community-member-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewerId = '11111111-1111-4111-8111-111111111111',
  communityId = '22222222-2222-4222-8222-222222222222',
  memberId = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444';
const slug = 'fixture-roster',
  joinedAt = '2026-12-26T15:21:42.123456Z';
const scope: MemberScope = {
  viewerId,
  communityId,
  slug,
  memberId,
  memberRole: 'MEMBER',
  viewerRole: 'OWNER',
  memberHandle: 'fixture-member',
  joinedAt,
  cursor: 'opaque',
};
const community = {
  id: communityId,
  slug,
  ownerId: viewerId,
  viewerRole: 'OWNER',
  viewerBanned: false,
  canRead: true,
  quarantined: true,
};
const row = { userId: memberId, handle: scope.memberHandle, role: 'MEMBER', joinedAt };
const path = `/api/v1/communities/${communityId}`,
  read = { expectedStatus: 200, rejectRedirect: true },
  write = { expectedStatus: 204, rejectRedirect: true, noRetry: true };
const unknown = { ok: false, unconfirmed: true };
beforeEach(() => vi.resetAllMocks());
function preflight(current = community, items: unknown = [row]) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ items });
}
it.each([
  [
    { kind: 'role', role: 'MODERATOR' },
    `${path}/members/${memberId}/role`,
    { method: 'PUT', body: { role: 'MODERATOR' } },
  ],
  [
    { kind: 'remove', reason: ' note ' },
    `${path}/members/${memberId}`,
    { method: 'DELETE', body: { reason: 'note' } },
  ],
  [{ kind: 'ban', reason: '' }, `${path}/bans`, { method: 'POST', body: { userId: memberId } }],
] as [MemberCommand, string, Record<string, unknown>][])(
  'native exact current owner %j returns 204 without replay even quarantined',
  async (command, endpoint, options) => {
    preflight();
    vi.mocked(api).mockResolvedValueOnce(undefined);
    expect(await mutateCommunityMember(scope, command)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
    expect(api).toHaveBeenNthCalledWith(2, path, read);
    expect(api).toHaveBeenNthCalledWith(3, `${path}/members?limit=30&cursor=opaque`, read);
    expect(api).toHaveBeenNthCalledWith(4, endpoint, { ...options, ...write });
    expect(api).toHaveBeenCalledTimes(4);
  },
);
it('current moderator can remove and ban lower member, including unavailable profile with exact active row', async () => {
  const moderator = { ...scope, viewerRole: 'MODERATOR' as const, memberHandle: null };
  preflight({ ...community, viewerRole: 'MODERATOR', ownerId: other }, [{ ...row, handle: null }]);
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await mutateCommunityMember(moderator, { kind: 'remove', reason: '' })).toEqual({
    ok: true,
  });
  expect(api).toHaveBeenNthCalledWith(4, `${path}/members/${memberId}`, {
    method: 'DELETE',
    ...write,
  });
});
it.each([
  [
    { ...scope, viewerRole: 'MODERATOR' },
    { kind: 'role', role: 'MODERATOR' },
  ],
  [
    { ...scope, viewerRole: 'MODERATOR', memberRole: 'MODERATOR' },
    { kind: 'ban', reason: '' },
  ],
  [
    { ...scope, memberId: viewerId },
    { kind: 'remove', reason: '' },
  ],
  [scope, { kind: 'role', role: 'MEMBER' }],
] as [MemberScope, MemberCommand][])(
  'invalid rank/self/same role scope sends no read or write',
  async (s, c) => {
    expect(await mutateCommunityMember(s, c)).toEqual(unknown);
    expect(api).not.toHaveBeenCalled();
  },
);
it.each([
  { viewerRole: 'MODERATOR' },
  { ownerId: other },
  { viewerBanned: true },
  { canRead: false },
  { slug: 'other' },
])('changed current authority %j sends no write', async (patch) => {
  preflight({ ...community, ...patch });
  expect(await mutateCommunityMember(scope, { kind: 'ban', reason: '' })).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { items: [] },
  { items: [row, row] },
  { items: [{ ...row, role: 'MODERATOR' }] },
  { items: [{ ...row, handle: 'changed' }] },
  { items: [{ ...row, joinedAt: '2026-12-27T00:00:00Z' }] },
])('wrong/missing/rejoined selected row %j sends no write', async ({ items }) => {
  preflight(community, items);
  expect(await mutateCommunityMember(scope, { kind: 'remove', reason: '' })).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('retired actor cannot read selected community', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await mutateCommunityMember(scope, { kind: 'ban', reason: '' })).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  new TypeError('lost'),
  new ApiError(403, undefined, 'Denied'),
  new ApiError(404, undefined, 'Missing'),
  new ApiError(409, undefined, 'Conflict'),
])('lost/current rank conflict is unconfirmed, no replay', async (error) => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await mutateCommunityMember(scope, { kind: 'ban', reason: '' })).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
