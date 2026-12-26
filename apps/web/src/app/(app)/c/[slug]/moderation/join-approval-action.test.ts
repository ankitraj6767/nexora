import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  approveJoinRequest,
  denyJoinRequest,
  unbanMember,
} from '../../../communities/community-moderation-actions';
import type { JoinDecisionScope, UnbanScope } from '@/lib/community-moderation-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const communityId = '11111111-1111-4111-8111-111111111111',
  requestId = '22222222-2222-4222-8222-222222222222',
  viewerId = '33333333-3333-4333-8333-333333333333',
  userId = '44444444-4444-4444-8444-444444444444',
  other = '55555555-5555-4555-8555-555555555555',
  slug = 'fixture',
  createdAt = '2026-12-26T15:00:00Z';
const scope: JoinDecisionScope = {
  communityId,
  requestId,
  viewerId,
  userId,
  slug,
  createdAt,
  viewerRole: 'OWNER',
  cursor: 'opaque',
};
const banScope: UnbanScope = {
  communityId,
  viewerId,
  userId,
  slug,
  createdAt,
  viewerRole: 'OWNER',
  expiresAt: null,
  bannedBy: viewerId,
  reason: 'Old reason',
};
const community = {
  id: communityId,
  slug,
  viewerRole: 'OWNER',
  ownerId: viewerId,
  viewerBanned: false,
  canRead: true,
  quarantined: false,
};
const row = { id: requestId, communityId, userId, createdAt, state: 'PENDING' };
const ban = { userId, createdAt, bannedBy: viewerId, reason: 'Old reason', active: true };
const path = `/api/v1/communities/${communityId}`,
  read = { expectedStatus: 200, rejectRedirect: true },
  write = { expectedStatus: 204, rejectRedirect: true, noRetry: true },
  unknown = { ok: false, unconfirmed: true };
beforeEach(() => vi.resetAllMocks());
function setup(current = community, items: unknown = [row]) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ items });
}
it('exact native approve204 is independent of document rendering and keeps one scoped write', async () => {
  setup();
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await approveJoinRequest(scope)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, `${path}/join-requests?limit=20&cursor=opaque`, read);
  expect(api).toHaveBeenNthCalledWith(4, `${path}/join-requests/${requestId}/approve`, {
    method: 'POST',
    ...write,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('native denial204 retains scoped private note and existing quarantine discretion', async () => {
  setup({ ...community, quarantined: true });
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await denyJoinRequest(scope, ' internal note ')).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(4, `${path}/join-requests/${requestId}/deny`, {
    method: 'POST',
    body: { reason: 'internal note' },
    ...write,
  });
});
it('quarantine cannot admit new members but never purports to deny as a side effect', async () => {
  setup({ ...community, quarantined: true });
  expect(await approveJoinRequest(scope)).toMatchObject({ ok: false });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { items: [] },
  { items: [{ ...row, state: 'APPROVED' }] },
  { items: [{ ...row, communityId: other }] },
  { items: [{ ...row, userId: other }] },
  { items: [{ ...row, createdAt: '2026-12-27T00:00:00Z' }] },
  { items: [row, row] },
])('wrong, terminal or absent selected pending row %j never mutates', async ({ items }) => {
  setup(community, items);
  expect(await denyJoinRequest(scope, '')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('retired actor/current moderator authority failed before target mutation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await approveJoinRequest(scope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  setup({ ...community, viewerRole: 'MEMBER' });
  expect(await approveJoinRequest(scope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  new TypeError('lost'),
  new ApiError(403, undefined, 'Denied'),
  new ApiError(404, undefined, 'Terminal'),
  new ApiError(409, undefined, 'Conflict'),
])('lost, denied or terminal decision is review-only and never replayed', async (error) => {
  setup();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await approveJoinRequest(scope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it('native active exact ban incarnation unban204 does not restore membership or use presence guessing', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([ban])
    .mockResolvedValueOnce(undefined);
  expect(await unbanMember(banScope)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(3, `${path}/bans?limit=25`, read);
  expect(api).toHaveBeenNthCalledWith(4, `${path}/bans/${userId}`, { method: 'DELETE', ...write });
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  { items: [] },
  { items: [{ ...ban, active: false }] },
  { items: [{ ...ban, createdAt: '2026-12-27T00:00:00Z' }] },
  { items: [{ ...ban, bannedBy: other }] },
  { items: [{ ...ban, reason: 'New reason' }] },
  { items: [{ ...ban, expiresAt: '2026-12-28T00:00:00Z' }] },
])('missing/capped/lapsed/mismatched current ban %j cannot lift', async ({ items }) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(items);
  expect(await unbanMember(banScope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('lost actual native unban reply cannot become inferred restoration or replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce([ban])
    .mockRejectedValueOnce(new TypeError('lost'));
  expect(await unbanMember(banScope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
