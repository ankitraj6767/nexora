import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { pinCommunityPost, unpinCommunityPost } from './pin-actions';
import { pinExpectationMet, visiblePinIds, type PinScope } from '@/lib/community-pin-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewerId = '11111111-1111-4111-8111-111111111111',
  communityId = '22222222-2222-4222-8222-222222222222',
  postId = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444',
  otherPost = '55555555-5555-4555-8555-555555555555';
const slug = 'fixture-pin',
  scope: PinScope = { viewerId, communityId, slug, viewerRole: 'OWNER', postId, pinned: false };
const community = {
  id: communityId,
  ownerId: viewerId,
  slug,
  viewerRole: 'OWNER',
  canRead: true,
  viewerBanned: false,
  quarantined: true,
};
const post = {
  id: postId,
  communityId,
  state: 'PUBLISHED',
  pendingApproval: false,
  archivedAt: null,
};
const second = { ...post, id: otherPost };
const path = `/api/v1/communities/${communityId}`,
  read = { expectedStatus: 200, rejectRedirect: true },
  unknown = { ok: false, unconfirmed: true };
beforeEach(() => vi.resetAllMocks());
function setup(view = community, selected: unknown = post, pins: unknown = [second]) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(selected)
    .mockResolvedValueOnce(pins);
}
it('pin native200 exact current live community target and returned ordered visible ids, no guessed totals or replay', async () => {
  setup();
  vi.mocked(api).mockResolvedValueOnce([post, second]);
  expect(await pinCommunityPost(scope)).toEqual({ ok: true, pinIds: [postId, otherPost] });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/posts/${postId}`, read);
  expect(api).toHaveBeenNthCalledWith(4, `${path}/pins`, read);
  expect(api).toHaveBeenNthCalledWith(5, `${path}/pins/${postId}`, {
    method: 'PUT',
    ...read,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(5);
});
it('current moderator exact selected existing pin removes via native204 and keeps existing quarantine policy', async () => {
  const mod = { ...scope, viewerRole: 'MODERATOR' as const, pinned: true };
  setup({ ...community, ownerId: other, viewerRole: 'MODERATOR' }, post, [post, second]);
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await unpinCommunityPost(mod)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(5, `${path}/pins/${postId}`, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
    noRetry: true,
  });
});
it('different current actor never reads original community', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await pinCommunityPost(scope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { viewerRole: 'MEMBER' },
  { ownerId: other },
  { viewerBanned: true },
  { canRead: false },
  { slug: 'other' },
])('old moderator scope %j cannot mutate pin', async (patch) => {
  setup({ ...community, ...patch });
  expect(await pinCommunityPost(scope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { id: otherPost },
  { communityId: other },
  { state: 'SCHEDULED' },
  { state: undefined },
  { pendingApproval: true },
  { archivedAt: '2026-12-26T12:00:00Z' },
])('wrong/held/archived/nonpublished selected post %j never pins', async (patch) => {
  setup(community, { ...post, ...patch });
  expect(await pinCommunityPost(scope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  { items: null },
  { items: [post, post] },
  { items: [{ ...second, communityId: other }] },
  { items: [post] },
])(
  'unavailable/duplicate/current already pinned list %j cannot replay old pin',
  async ({ items }) => {
    setup(community, post, items);
    expect(await pinCommunityPost(scope)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(4);
  },
);
it('old unpin button does not send idempotent native DELETE when selected is absent from current visible list', async () => {
  setup(community, post, [second]);
  expect(await unpinCommunityPost({ ...scope, pinned: true })).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  { items: [] },
  { items: [second] },
  { items: [post, post] },
  { items: [{ ...post, communityId: other }] },
  { items: [{ ...post, archivedAt: '2026-12-26T12:00:00Z' }] },
])(
  'native200 with hidden/missing/malformed selected pin receipt %j remains review-only',
  async ({ items }) => {
    setup();
    vi.mocked(api).mockResolvedValueOnce(items);
    expect(await pinCommunityPost(scope)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(5);
  },
);
it('native current cap refusal preserves exact field code and never infers capacity from visible length', async () => {
  setup(community, post, []);
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      422,
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Cap',
          details: [{ field: 'postId', code: 'TOO_MANY_PINS', message: 'Unpin first' }],
        },
      },
      '',
    ),
  );
  const result = await pinCommunityPost(scope);
  expect(result).toEqual({ ok: false, code: 'TOO_MANY_PINS', error: 'Unpin first' });
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([
  new TypeError('lost'),
  new ApiError(404, undefined, 'Missing'),
  new ApiError(403, undefined, 'Denied'),
])('lost or denied native current pin response is unknown, no replay', async (error) => {
  setup();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await pinCommunityPost(scope)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(5);
});
it('visible current acknowledgment must match exact ordered receipt or selected unpin absence, never hidden totals', () => {
  expect(visiblePinIds([second, post], communityId)).toEqual([otherPost, postId]);
  expect(
    pinExpectationMet({ kind: 'pin', postId, ids: [postId, otherPost] }, [otherPost, postId]),
  ).toBe(false);
  expect(
    pinExpectationMet({ kind: 'pin', postId, ids: [postId, otherPost] }, [postId, otherPost]),
  ).toBe(true);
  expect(pinExpectationMet({ kind: 'unpin', postId }, null)).toBe(false);
  expect(pinExpectationMet({ kind: 'unpin', postId }, [otherPost])).toBe(true);
});
