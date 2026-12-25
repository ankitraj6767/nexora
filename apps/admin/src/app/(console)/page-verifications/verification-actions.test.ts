import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { decideVerification, lookUpPage, revokeVerification } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const requestId = '00000000-0000-4000-8000-000000000001',
  pageId = '00000000-0000-4000-8000-000000000002',
  requestedBy = '00000000-0000-4000-8000-000000000003',
  other = '00000000-0000-4000-8000-000000000004';
const createdAt = '2026-12-01T00:00:00Z';
const target = { requestId, pageId, requestedBy, createdAt };
const pending = { id: requestId, pageId, requestedBy, createdAt, state: 'PENDING' };
const rejected = {
  ...pending,
  state: 'REJECTED',
  decidedAt: '2026-12-02T00:00:00Z',
  decisionNote: 'Requester note',
};
const page = {
  id: pageId,
  slug: 'synthetic-page',
  name: 'Synthetic',
  category: 'Creator',
  state: 'PUBLISHED',
  verified: true,
  followerCount: 0,
};
const audit = 'Synthetic private audit justification';
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
beforeEach(() => vi.resetAllMocks());
it('validates exact queue target and rejection receipt, keeps requester note separate from audit header', async () => {
  vi.mocked(api).mockResolvedValueOnce([pending]).mockResolvedValueOnce(rejected);
  const result = await decideVerification(target, false, ' Requester note ', ` ${audit} `);
  expect(result.decided?.state).toBe('REJECTED');
  expect(result.success).toContain('Rejected');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/admin/page-verifications?limit=100', read],
    [
      `/api/v1/admin/page-verifications/${requestId}/decision`,
      {
        method: 'POST',
        body: { approve: false, note: 'Requester note' },
        justification: audit,
        expectedStatus: 200,
      },
    ],
  ]);
});
it.each([
  { ...rejected, id: other },
  { ...rejected, pageId: other },
  { ...rejected, requestedBy: other },
  { ...rejected, state: 'APPROVED' },
  { ...rejected, decisionNote: 'Different' },
  { ...rejected, decidedAt: null },
  null,
])('does not claim inaccurate staff decision receipt %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce([pending]).mockResolvedValueOnce(raw);
  const result = await decideVerification(target, false, 'Requester note', audit);
  expect(result.check).toBe(true);
  expect(result.decided).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('queue absence or wrong target is not decision proof; no write', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ ...pending, pageId: other }]);
  expect((await decideVerification(target, true, '', audit)).check).toBe(true);
  expect((await decideVerification(target, true, '', audit)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('preserves MFA permission refusal and never replays ambiguous write', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([pending])
    .mockRejectedValueOnce(
      new ApiError(
        403,
        { error: { code: 'MFA_REQUIRED', message: 'Strong factor required' } },
        'fixture',
      ),
    );
  const refused = await decideVerification(target, true, '', audit);
  expect(refused.needsPasskey).toBe(true);
  expect(refused.decided).toBeUndefined();
  vi.mocked(api).mockResolvedValueOnce([pending]).mockRejectedValueOnce(Error('transport'));
  expect((await decideVerification(target, true, '', audit)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(4);
});
it('approval exact note omission and correct state', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([pending])
    .mockResolvedValueOnce({ ...pending, state: 'APPROVED', decidedAt: '2026-12-02T00:00:00Z' });
  expect((await decideVerification(target, true, '', audit)).decided?.state).toBe('APPROVED');
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/admin/page-verifications/${requestId}/decision`, {
    method: 'POST',
    body: { approve: true },
    justification: audit,
    expectedStatus: 200,
  });
});
it('requires exact lookup slug, exact current page and verified:false receipt before claiming revoke', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, verified: false });
  expect((await revokeVerification(pageId, 'synthetic-page', audit)).success).toContain(
    'Badge revoked',
  );
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/pages/by-slug/synthetic-page', read],
    [
      `/api/v1/admin/pages/${pageId}/verification/revoke`,
      { method: 'POST', justification: audit, expectedStatus: 200 },
    ],
  ]);
});
it.each([{ ...page, id: other }, { ...page, slug: 'wrong' }, { ...page, verified: true }, null])(
  'does not claim revoked on wrong receipt %j',
  async (raw) => {
    vi.mocked(api).mockResolvedValueOnce(page).mockResolvedValueOnce(raw);
    const result = await revokeVerification(pageId, 'synthetic-page', audit);
    expect(result.check).toBe(true);
    expect(result.success).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('malformed slug/justification or stale preflight never writes', async () => {
  expect(await lookUpPage('bad!')).toHaveProperty('error');
  expect(await decideVerification(target, false, '', audit)).toHaveProperty('error');
  expect(await revokeVerification(pageId, 'synthetic-page', 'short')).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValue({ ...page, verified: false });
  expect((await revokeVerification(pageId, 'synthetic-page', audit)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
