import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { deletePage } from '@/app/(app)/pages/[pageId]/publication/page-publication-actions';
import { validPageDeletion, type PublicationScope } from './page-publication-receipt';
import type { PageView } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  owner = '33333333-3333-4333-8333-333333333333';
const page = {
  id: pageId,
  ownerUserId: owner,
  viewerRole: 'ADMIN',
  slug: 'synthetic-page',
  state: 'DRAFT',
  canPublish: false,
} as PageView;
const scope: PublicationScope = {
  pageId,
  viewerId: viewer,
  ownerId: owner,
  slug: 'synthetic-page',
  state: 'DRAFT',
};
const unknown = { ok: false, unconfirmed: true };
function reads(current = page) {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(current);
}
beforeEach(() => vi.resetAllMocks());
it('exact current typed slug, no action when wrong, blank or changed confirmation', async () => {
  expect(validPageDeletion(scope, scope.slug)).toBe(true);
  for (const typed of ['', scope.slug.toUpperCase(), ` ${scope.slug}`, scope.slug + '-other']) {
    expect(validPageDeletion(scope, typed)).toBe(false);
    expect(await deletePage(scope, typed)).toEqual(unknown);
  }
  expect(api).not.toHaveBeenCalled();
});
it('requires fresh exact admin/selected state and native empty204, no retry', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await deletePage(scope, scope.slug)).toEqual({ ok: true });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}`, {
    method: 'DELETE',
    expectedStatus: 204,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it('retired current actor, changed owner/slug/state and demoted role cannot delete', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner });
  expect(await deletePage(scope, scope.slug)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  for (const fresh of [
    { ...page, ownerUserId: viewer },
    { ...page, slug: 'different' },
    { ...page, state: 'PUBLISHED', canPublish: true } as PageView,
    { ...page, viewerRole: 'EDITOR' } as PageView,
  ]) {
    vi.resetAllMocks();
    reads(fresh);
    expect(await deletePage(scope, scope.slug)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  }
});
it('lost, refused and missing native receipt require review without replay or missing inference', async () => {
  for (const failure of [
    new Error('lost'),
    new ApiError(403, undefined, 'denied'),
    new ApiError(404, undefined, 'missing'),
  ]) {
    vi.resetAllMocks();
    reads();
    vi.mocked(api).mockRejectedValueOnce(failure);
    expect(await deletePage(scope, scope.slug)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  }
});
