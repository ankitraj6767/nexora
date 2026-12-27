import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { transferPageOwnership } from '@/app/(app)/pages/[pageId]/page-manage-actions';
import {
  exactOwnershipTarget,
  exactPageOwnerReceipt,
  validOwnershipTransfer,
  type PageOwnerTarget,
} from './page-role-receipt';
import type { PageMemberView, PageView } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
const owner = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  heir = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444';
const scope = { pageId, viewerId: owner, ownerId: owner },
  since = '2026-12-25T00:00:00.123456Z';
const page = {
  id: pageId,
  ownerUserId: owner,
  viewerRole: 'ADMIN',
  slug: 'synthetic-page',
} as PageView;
const target: PageOwnerTarget = {
  kind: 'member',
  userId: heir,
  role: 'ADMIN',
  since,
  handle: 'synthetic-heir',
};
const roster: PageMemberView[] = [
  { userId: owner, role: 'ADMIN', since },
  { userId: heir, role: 'ADMIN', since, handle: target.handle },
  { userId: other, role: 'EDITOR', since },
];
const typed = `@${target.handle}`,
  unknown = { ok: false, unconfirmed: true };
function reads(current = page, rows: unknown = roster) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(rows);
}
beforeEach(() => vi.resetAllMocks());
it('current owner and exact selected current admin handle required; no local-role eligibility inference', () => {
  expect(validOwnershipTransfer(scope, target, typed)).toBe(true);
  expect(validOwnershipTransfer(scope, target, target.handle)).toBe(false);
  expect(validOwnershipTransfer({ ...scope, viewerId: other }, target, typed)).toBe(false);
  expect(validOwnershipTransfer(scope, { ...target, userId: owner }, typed)).toBe(false);
  expect(exactOwnershipTarget(roster, scope, target, typed)).toBe(true);
  expect(
    exactOwnershipTarget(roster, scope, { ...target, since: '2026-12-26T00:00:00Z' }, typed),
  ).toBe(false);
  expect(exactOwnershipTarget(roster, scope, { ...target, handle: 'other' }, '@other')).toBe(false);
});
it('native receipt requires exact page and new owner, previous owner remains actual ADMIN', () => {
  expect(exactPageOwnerReceipt({ ...page, ownerUserId: heir }, scope, target, page.slug)).toBe(
    true,
  );
  for (const receipt of [
    page,
    { ...page, ownerUserId: other },
    { ...page, ownerUserId: heir, viewerRole: undefined },
    { ...page, ownerUserId: heir, slug: 'other' },
    { ...page, id: other, ownerUserId: heir },
  ])
    expect(exactPageOwnerReceipt(receipt, scope, target, page.slug)).toBe(false);
});
it('exact current owner and visible selected roster, native200 one explicit request, no replay', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce({ ...page, ownerUserId: heir });
  expect(await transferPageOwnership(scope, target, typed)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledTimes(4);
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}/owner`, {
    method: 'POST',
    body: { newOwnerId: heir },
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
});
it('old viewer or owner, target role/handle/incarnation change refuses without write', async () => {
  expect(await transferPageOwnership(scope, target, 'wrong')).toEqual(unknown);
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await transferPageOwnership(scope, target, typed)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  reads({ ...page, ownerUserId: other });
  expect(await transferPageOwnership(scope, target, typed)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  for (const changed of [
    { ...target, role: 'EDITOR' },
    { ...target, handle: 'changed' },
    { ...target, since: '2026-12-26T00:00:00Z' },
  ]) {
    vi.resetAllMocks();
    reads(page, [roster[0], changed]);
    expect(await transferPageOwnership(scope, target, typed)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  }
});
it('generic authoritative ineligible refusal exposes no target state, other conflicts/loss review-only', async () => {
  reads();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      422,
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'generic',
          details: [{ field: 'newOwnerId', code: 'OWNER_NOT_ELIGIBLE', message: 'generic' }],
        },
      },
      'generic',
    ),
  );
  expect(await transferPageOwnership(scope, target, typed)).toEqual({
    ok: false,
    error: 'pages.roles.transferNotEligible',
  });
  expect(api).toHaveBeenCalledTimes(4);
  for (const failure of [new Error('lost'), new ApiError(409, undefined, 'conflict')]) {
    vi.resetAllMocks();
    reads();
    vi.mocked(api).mockRejectedValueOnce(failure);
    expect(await transferPageOwnership(scope, target, typed)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(4);
  }
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce(page);
  expect(await transferPageOwnership(scope, target, typed)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
