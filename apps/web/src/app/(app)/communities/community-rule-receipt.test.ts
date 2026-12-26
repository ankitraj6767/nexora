import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { addRule, editRule, removeRule } from './community-actions';
import { exactRules, sameRules } from '@/lib/community-rule-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const viewerId = '11111111-1111-4111-8111-111111111111',
  communityId = '22222222-2222-4222-8222-222222222222',
  slug = 'fixture-rules',
  firstId = '33333333-3333-4333-8333-333333333333',
  thirdId = '44444444-4444-4444-8444-444444444444',
  newId = '55555555-5555-4555-8555-555555555555';
const first = { id: firstId, sortOrder: 1, title: 'First', description: 'Old detail' },
  third = { id: thirdId, sortOrder: 3, title: 'Third' };
const base = [first, third],
  scope = { viewerId, communityId, slug, base },
  view = {
    id: communityId,
    slug,
    ownerId: viewerId,
    viewerRole: 'OWNER',
    viewerBanned: false,
    canRead: true,
  };
const path = `/api/v1/communities/${communityId}/rules`,
  read = { expectedStatus: 200, rejectRedirect: true };
const draft = { title: 'New title', description: '' };
const unknown = { ok: false, unconfirmed: true };
beforeEach(() => vi.resetAllMocks());
function preflight(current = view, rules: unknown = base) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(rules);
}
it('native201 exact new id and order after current gap, normalized text, no refresh-coupled write', async () => {
  preflight();
  const rule = { id: newId, sortOrder: 4, title: draft.title };
  vi.mocked(api).mockResolvedValueOnce({ ...rule, description: null });
  expect(await addRule(scope, { title: ' New title ', description: ' ' })).toEqual({
    ok: true,
    rule,
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/communities/${communityId}`, read);
  expect(api).toHaveBeenNthCalledWith(3, path, read);
  expect(api).toHaveBeenNthCalledWith(4, path, {
    method: 'POST',
    body: draft,
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('exact PATCH sparse clear leaves sort order and id, returns normalized description omission', async () => {
  preflight();
  const rule = { id: firstId, sortOrder: 1, title: 'First' };
  vi.mocked(api).mockResolvedValueOnce({ ...rule, description: null });
  expect(await editRule(scope, firstId, { title: 'First', description: ' ' })).toEqual({
    ok: true,
    rule,
  });
  expect(api).toHaveBeenNthCalledWith(4, `${path}/${firstId}`, {
    method: 'PATCH',
    body: { description: '' },
    ...read,
    noRetry: true,
  });
});
it('native204 removes exact rule and keeps other numbers untouched', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await removeRule(scope, firstId)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(4, `${path}/${firstId}`, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
    noRetry: true,
  });
});
it.each([
  { ownerId: newId },
  { viewerRole: 'MODERATOR' },
  { viewerBanned: true },
  { canRead: false },
  { slug: 'other' },
])('retired authority %j writes nothing', async (patch) => {
  preflight({ ...view, ...patch });
  expect(await addRule(scope, draft)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([null, [], [first, { ...third, title: 'Changed' }], [first, { ...third, sortOrder: 1 }]])(
  'unavailable/stale/invalid rule list %j never mutates',
  async (list) => {
    preflight(view, list);
    expect(await editRule(scope, firstId, draft)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it.each([
  { id: firstId, sortOrder: 4, title: 'New title' },
  { id: newId, sortOrder: 3, title: 'New title' },
  { id: newId, sortOrder: 4, title: 'Wrong' },
  { id: newId, sortOrder: 4, title: 'New title', description: 'Wrong' },
])('malformed/mismatched new receipt %j remains unknown and no replay', async (receipt) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await addRule(scope, draft)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  { ...first, title: 'New title', description: null, id: newId },
  { ...first, title: 'New title', description: null, sortOrder: 2 },
])('wrong edit id/number remains unknown: %j', async (receipt) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await editRule(scope, firstId, draft)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  new TypeError('lost'),
  new ApiError(404, undefined, 'Missing'),
  new ApiError(403, undefined, 'Denied'),
])('lost/denied native204 receipt not a removal or automatic replay', async (error) => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await removeRule(scope, firstId)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
it('current read unavailable differs from confirmed empty and surviving numbering is exact', () => {
  expect(exactRules(null)).toBeNull();
  expect(exactRules([])).toEqual([]);
  expect(exactRules([third, first])).toEqual(base);
  expect(sameRules(base, [third, first])).toBe(true);
  expect(exactRules([third, { ...first, sortOrder: 3 }])).toBeNull();
});
