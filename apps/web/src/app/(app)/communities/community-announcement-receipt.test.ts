import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { postAnnouncement, removeAnnouncement } from './community-announcement-actions';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
import { announcementSelection } from '@/lib/community-announcement-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewerId = '11111111-1111-4111-8111-111111111111',
  communityId = '22222222-2222-4222-8222-222222222222',
  announcementId = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444',
  newId = '55555555-5555-4555-8555-555555555555',
  slug = 'fixture-moderation',
  createdAt = '2026-12-26T12:00:00.123456Z';
const scope: ModerationScope = { communityId, slug, viewerId, viewerRole: 'OWNER' };
const community = {
  id: communityId,
  ownerId: viewerId,
  slug,
  viewerRole: 'OWNER',
  canRead: true,
  viewerBanned: false,
  quarantined: true,
};
const row = {
  id: announcementId,
  communityId,
  createdBy: other,
  createdAt,
  body: 'Original notice',
};
const selected = announcementSelection(row);
const receipt = { id: newId, communityId, createdBy: viewerId, createdAt, body: 'New notice' };
const path = `/api/v1/communities/${communityId}`,
  read = { expectedStatus: 200, rejectRedirect: true },
  unknown = { ok: false, unconfirmed: true };
beforeEach(() => vi.resetAllMocks());
function setup(current = community, list: unknown = [row]) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(list);
}
it('exact native201 current owner announcement permits existing quarantine and normalizes text, no pin/post or replay', async () => {
  setup();
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await postAnnouncement(scope, ' New notice ')).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, `${path}/announcements?limit=20`, read);
  expect(api).toHaveBeenNthCalledWith(4, `${path}/announcements`, {
    method: 'POST',
    body: { body: 'New notice' },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('current moderator can remove the precise visible selected row, even another moderator authored it', async () => {
  const moderator = { ...scope, viewerRole: 'MODERATOR' as const };
  setup({ ...community, viewerRole: 'MODERATOR', ownerId: other });
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await removeAnnouncement(moderator, selected)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(4, `${path}/announcements/${announcementId}`, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
    noRetry: true,
  });
});
it('unavailable or old actor cannot read or mutate current community', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await postAnnouncement(scope, 'New')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { ownerId: other },
  { viewerRole: 'MEMBER' },
  { viewerBanned: true },
  { canRead: false },
  { slug: 'other' },
])('retired authority %j fails before any announcement mutation', async (patch) => {
  setup({ ...community, ...patch });
  expect(await removeAnnouncement(scope, selected)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { items: [] },
  { items: [{ ...row, body: 'Changed' }] },
  { items: [{ ...row, pinnedUntil: '2027-01-01T00:00:00Z' }] },
  { items: [{ ...row, communityId: other }] },
  { items: null },
  { items: [row, row] },
])(
  'missing/hidden/replaced/invalid selected announcement %j never removes or guesses absence',
  async ({ items }) => {
    setup(community, items);
    expect(await removeAnnouncement(scope, selected)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it.each([
  { id: announcementId },
  { communityId: other },
  { createdBy: other },
  { body: 'Other' },
  { createdAt: '2026-02-30T12:00:00Z' },
  { pinnedUntil: '2027-01-01T00:00:00Z' },
  { postId: other },
])('wrong/duplicate native201 receipt %j is unconfirmed', async (patch) => {
  setup();
  vi.mocked(api).mockResolvedValueOnce({ ...receipt, ...patch });
  expect(await postAnnouncement(scope, 'New notice')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  new TypeError('lost'),
  new ApiError(403, undefined, 'Denied'),
  new ApiError(404, undefined, 'Missing'),
  new ApiError(409, undefined, 'Conflict'),
])('lost/denied selected native delete stays unconfirmed, no automatic replay', async (error) => {
  setup();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await removeAnnouncement(scope, selected)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it('definite server cap rejection preserves draft without confirming, hidden rows do not imply available capacity', async () => {
  setup(community, []);
  vi.mocked(api).mockRejectedValueOnce(new ApiError(422, undefined, 'Maximum notices'));
  expect(await postAnnouncement(scope, 'New notice')).toEqual({
    ok: false,
    error: 'Maximum notices',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('blank or excessive announcement cannot reach native write', async () => {
  expect(await postAnnouncement(scope, '  ')).toMatchObject({ ok: false });
  expect(await postAnnouncement(scope, 'x'.repeat(2001))).toMatchObject({ ok: false });
  expect(api).not.toHaveBeenCalled();
});
