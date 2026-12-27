import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { requestPageVerification } from '@/app/(app)/pages/[pageId]/verification/page-verification-actions';
import {
  exactVerificationHistory,
  exactVerificationReceipt,
  pageVerificationScope,
  verificationEvidence,
  type PageVerificationScope,
} from './page-verification-receipt';
import type { PageView } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  owner = '33333333-3333-4333-8333-333333333333',
  requestId = '44444444-4444-4444-8444-444444444444',
  priorId = '55555555-5555-4555-8555-555555555555';
const page = {
  id: pageId,
  ownerUserId: owner,
  viewerRole: 'ADMIN',
  slug: 'synthetic-page',
  state: 'PUBLISHED',
  canPublish: true,
  verified: false,
} as PageView;
const scope: PageVerificationScope = {
  pageId,
  viewerId: viewer,
  ownerId: owner,
  slug: 'synthetic-page',
  state: 'PUBLISHED',
  verified: false,
};
const pending = {
  id: requestId,
  pageId,
  requestedBy: viewer,
  state: 'PENDING',
  createdAt: '2026-12-27T00:00:00Z',
};
const prior = {
  id: priorId,
  pageId,
  requestedBy: owner,
  state: 'REJECTED',
  createdAt: '2026-12-24T00:00:00Z',
  decidedAt: '2026-12-25T00:00:00Z',
  decisionNote: 'Synthetic decision',
};
const unknown = { ok: false, unconfirmed: true };
function reads(history: unknown = []) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(history);
}
beforeEach(() => vi.resetAllMocks());
it('exact current page admin/publication and verified state, bounded history strips requester/evidence data', () => {
  expect(pageVerificationScope(page, pageId, viewer)).toEqual(scope);
  expect(pageVerificationScope({ ...page, viewerRole: 'EDITOR' }, pageId, viewer)).toBeNull();
  expect(
    pageVerificationScope({ ...page, verified: undefined } as unknown as PageView, pageId, viewer),
  ).toBeNull();
  expect(exactVerificationHistory([], pageId)).toEqual([]);
  expect(exactVerificationHistory([pending, prior], pageId)).toEqual([
    {
      id: requestId,
      state: 'PENDING',
      createdAt: pending.createdAt,
      decidedAt: null,
      decisionNote: null,
    },
    {
      id: priorId,
      state: 'REJECTED',
      createdAt: prior.createdAt,
      decidedAt: prior.decidedAt,
      decisionNote: prior.decisionNote,
    },
  ]);
  for (const raw of [
    undefined,
    [pending, pending],
    [{ ...pending, pageId: owner }],
    [{ ...pending, requestedBy: null }],
    [{ ...pending, createdAt: '2026-02-31T00:00:00Z' }],
    [{ ...pending, decidedAt: prior.decidedAt }],
    [{ ...prior, decidedAt: null }],
    [prior, pending],
    Array.from({ length: 21 }, () => pending),
  ])
    expect(exactVerificationHistory(raw, pageId)).toBeNull();
});
it('optional bounded evidence lines normalized and deduped, invalid never sent', () => {
  expect(verificationEvidence('')).toEqual([]);
  expect(verificationEvidence(' Synthetic reference \n\nSynthetic reference\n Other ')).toEqual([
    'Synthetic reference',
    'Other',
  ]);
  expect(verificationEvidence(Array.from({ length: 11 }, () => 'ref').join('\n'))).toBeNull();
  expect(verificationEvidence('x'.repeat(501))).toBeNull();
});
it('exact native new PENDING own requester receipt only; no evidence or badge claim', () => {
  expect(exactVerificationReceipt(pending, scope, [])).toBe(true);
  for (const raw of [
    { ...pending, requestedBy: owner },
    { ...pending, pageId: owner },
    { ...pending, state: 'APPROVED' },
    { ...pending, decisionNote: 'unexpected' },
    undefined,
  ])
    expect(exactVerificationReceipt(raw, scope, [])).toBe(false);
  const previous = exactVerificationHistory([pending], pageId);
  expect(previous).not.toBeNull();
  expect(exactVerificationReceipt(pending, scope, previous!)).toBe(false);
});
it('current published unverified admin request exact native201 and bounded preflight no retry', async () => {
  reads([prior]);
  vi.mocked(api).mockResolvedValueOnce(pending);
  expect(await requestPageVerification(scope, 'Synthetic reference')).toEqual({ ok: true });
  expect(api).toHaveBeenCalledTimes(4);
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}/verification`, {
    method: 'POST',
    body: { evidence: ['Synthetic reference'] },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
});
it('unpublished, verified, retired actor, visible pending or malformed history refuse without create', async () => {
  for (const invalid of [
    { ...scope, state: 'DRAFT' as const },
    { ...scope, verified: true },
  ])
    expect(await requestPageVerification(invalid, 'ref')).toEqual(unknown);
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner });
  expect(await requestPageVerification(scope, 'ref')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  for (const history of [[pending], undefined]) {
    vi.resetAllMocks();
    reads(history ?? {});
    expect(await requestPageVerification(scope, 'ref')).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  }
});
it('lost malformed or native conflict receipt leaves unknown review, never replays', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce({ ...pending, requestedBy: owner });
  expect(await requestPageVerification(scope, 'ref')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
  for (const error of [new Error('lost response'), new ApiError(409, undefined, 'pending')]) {
    vi.resetAllMocks();
    reads();
    vi.mocked(api).mockRejectedValueOnce(error);
    expect(await requestPageVerification(scope, 'ref')).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(4);
  }
});
