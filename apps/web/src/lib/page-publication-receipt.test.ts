import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { setPagePublication } from '@/app/(app)/pages/[pageId]/publication/page-publication-actions';
import {
  allowedPublicationTarget,
  exactPublicationReceipt,
  publicationScope,
  type PublicationScope,
} from './page-publication-receipt';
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
const published: PageView = { ...page, state: 'PUBLISHED', canPublish: true },
  unpublished: PageView = { ...page, state: 'UNPUBLISHED', canPublish: false };
const unknown = { ok: false, unconfirmed: true },
  strict = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
function reads(current = page) {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(current);
}
beforeEach(() => vi.resetAllMocks());
it('current exact native admin scope and state drives explicit desired transition only', () => {
  expect(publicationScope(page, pageId, viewer)).toEqual(scope);
  expect(publicationScope({ ...page, viewerRole: 'EDITOR' }, pageId, viewer)).toBeNull();
  expect(publicationScope(page, pageId, null)).toBeNull();
  expect(publicationScope({ ...page, canPublish: true }, pageId, viewer)).toBeNull();
  expect(allowedPublicationTarget(scope, 'PUBLISHED')).toBe(true);
  expect(allowedPublicationTarget(scope, 'UNPUBLISHED')).toBe(false);
  expect(allowedPublicationTarget({ ...scope, state: 'PUBLISHED' }, 'UNPUBLISHED')).toBe(true);
  expect(allowedPublicationTarget({ ...scope, state: 'UNPUBLISHED' }, 'PUBLISHED')).toBe(true);
});
it('receipt requires exact native page/owner/admin/slug/state and canPublish, never generic success', () => {
  expect(exactPublicationReceipt(published, scope, 'PUBLISHED')).toBe(true);
  for (const receipt of [
    page,
    { ...published, ownerUserId: viewer },
    { ...published, slug: 'other' },
    { ...published, viewerRole: undefined },
    { ...published, canPublish: false },
  ])
    expect(exactPublicationReceipt(receipt, scope, 'PUBLISHED')).toBe(false);
  expect(
    exactPublicationReceipt(unpublished, { ...scope, state: 'PUBLISHED' }, 'UNPUBLISHED'),
  ).toBe(true);
});
it('native current exact PUBLISHED and UNPUBLISHED POST200 receipts, no retry or optimistic result', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce(published);
  expect(await setPagePublication(scope, 'PUBLISHED')).toEqual({ ok: true, state: 'PUBLISHED' });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}/state`, {
    method: 'POST',
    body: { state: 'PUBLISHED' },
    ...strict,
  });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  reads(published);
  vi.mocked(api).mockResolvedValueOnce(unpublished);
  expect(await setPagePublication({ ...scope, state: 'PUBLISHED' }, 'UNPUBLISHED')).toEqual({
    ok: true,
    state: 'UNPUBLISHED',
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it('old viewer, changed owner/state/role, or unsupported desired transition cannot send write', async () => {
  expect(await setPagePublication(scope, 'UNPUBLISHED')).toEqual(unknown);
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner });
  expect(await setPagePublication(scope, 'PUBLISHED')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  for (const fresh of [
    published,
    { ...page, ownerUserId: viewer },
    { ...page, viewerRole: 'EDITOR' } as PageView,
  ]) {
    vi.resetAllMocks();
    reads(fresh);
    expect(await setPagePublication(scope, 'PUBLISHED')).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  }
});
it('lost, malformed or denied native receipt requires review, no replay', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce(page);
  expect(await setPagePublication(scope, 'PUBLISHED')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockRejectedValueOnce(new Error('lost response'));
  expect(await setPagePublication(scope, 'PUBLISHED')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'denied'));
  expect(await setPagePublication(scope, 'PUBLISHED')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
